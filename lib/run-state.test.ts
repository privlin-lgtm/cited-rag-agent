import { describe, expect, it } from 'vitest';
import type { StepEvent } from './agent/loop';
import { checkedCount, initialRun, markers, reduce, searched, verdict, type CitationsEvent, type RunState, type WireEvent } from './run-state';

const step = (round: number, tool = 'search_documents', overrides: Partial<StepEvent> = {}): StepEvent => ({ type: 'step', round, reason: '', tool, input: {}, hits: [], ...overrides });
const play = (events: WireEvent[]): RunState => events.reduce(reduce, initialRun);

const citations = (results: CitationsEvent['results']): CitationsEvent => ({ type: 'citations', status: 'complete', segments: [], results, excerpts: [] });

describe('reduce', () => {
  it('keeps streamed text pending until the first step of its round arrives, then shows it as the step reason', () => {
    let state = play([{ type: 'answer', text: 'Looking for cancel' }, { type: 'answer', text: 'ation rules.' }]);
    expect(state.pending).toBe('Looking for cancelation rules.');
    state = reduce(state, step(1));
    expect(state.pending).toBe('');
    expect(state.steps).toHaveLength(1);
  });

  it('keeps the next round\'s text while its parallel steps arrive', () => {
    const state = play([step(1), step(1, 'keyword_search'), { type: 'answer', text: 'The answer starts' }, step(2)]);
    expect(state.steps.map(({ round }) => round)).toEqual([1, 1, 2]);
    expect(state.pending).toBe('');
    const second = play([step(1), { type: 'answer', text: 'Final' }, { type: 'answer', text: ' answer.' }]);
    expect(second.pending).toBe('Final answer.');
    expect(reduce(play([step(1), step(1, 'keyword_search')]), { type: 'answer', text: 'x' }).pending).toBe('x');
  });

  it.each([
    ['Its quote model [holds these fields](#):', 'Its quote model holds these fields:'],
    ['**[Article 78](https://example.org/psd2)** sets the [time of receipt](#), see [Article 83]().', '**Article 78** sets the time of receipt, see Article 83.'],
    ['The limit is 180 days [[1]](https://example.org/x), see the [guide](https://example.org/x "Guide").', 'The limit is 180 days [1], see the guide.'],
    ['See [A](https://example.org/A_(b)) and [the guide](cfpb-guide.pdf#page=3) and [v2](cfpb_guide.v2.pdf).', 'See A and the guide and v2.'],
    ['[The fee](0.5%) and [the payer](Art.64) and [the sender](1005.33(c)) stay.', '[The fee](0.5%) and [the payer](Art.64) and [the sender](1005.33(c)) stay.'],
    ['§ 1005.33 [the provider] (the sender), [the payer](see Article 64) and "[sender](s)" stay.', '§ 1005.33 [the provider] (the sender), [the payer](see Article 64) and "[sender](s)" stay.'],
  ])('shows a link Claude wrote as its text, without the target: %s', (text, shown) => {
    const pending = [text.slice(0, 20), text.slice(20)].reduce((state, part) => reduce(state, { type: 'answer', text: part }), initialRun);
    expect(pending.pending).toBe(shown);
    expect(play([{ ...citations([]), segments: [{ text, refs: [0] }] }]).citations?.segments).toEqual([{ text: shown, refs: [0] }]);
  });

  it('removes a link target that crosses a citation boundary and keeps each part\'s citation', () => {
    const segments = [{ text: 'See [', refs: [] }, { text: 'Article 78', refs: [0] }, { text: '](https://example.org/x).', refs: [] }];
    expect(play([{ ...citations([]), segments }]).citations?.segments).toEqual([{ text: 'See ', refs: [] }, { text: 'Article 78', refs: [0] }, { text: '.', refs: [] }]);
  });

  it('judges the sentence the reader sees, not the link target', () => {
    const state = play([step(1), { ...citations([]), segments: [{ text: 'You must use a password [guide](https://example.org/?)', refs: [] }] }]);
    expect(verdict(state.citations!, state.steps).uncited).toHaveLength(1);
  });

  it('replaces the pending text with the citation segments, and drops it on an error', () => {
    const event = citations([]);
    expect(play([{ type: 'answer', text: 'Draft' }, event]).citations).toEqual(event);
    expect(play([{ type: 'answer', text: 'Draft' }, event]).pending).toBe('');
    const failed = play([{ type: 'answer', text: 'Draft' }, { type: 'error', message: 'Overloaded', excerpts: [] }]);
    expect(failed.pending).toBe('');
    expect(failed.error?.message).toBe('Overloaded');
  });

  it('stores the done event', () => {
    const done: WireEvent = { type: 'done', model: 'm', inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, costUsd: 0.01, latencyMs: 5 };
    expect(play([done]).done).toBe(done);
  });
});

describe('citation display', () => {
  const event = citations([
    { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] },
    { ok: true, excerpt: 1, chunkId: '10', blocks: [1, 2] },
    { ok: false, reason: 'text' },
    { ok: true, excerpt: 2, chunkId: '11', blocks: [0, 1] },
  ]);

  it('counts checked citations and words the badge', () => {
    expect(checkedCount(event)).toBe(3);
    expect(verdict(event, [step(1)]).label).toBe('3 of 4 citations checked');
  });

  it('words the badge "no citations" when nothing was cited, and counts once something was', () => {
    expect(verdict(citations([]), [step(1)]).label).toBe('no citations');
    expect(verdict(citations([{ ok: false, reason: 'text' }]), [step(1)]).label).toBe('0 of 1 citations checked');
    expect(verdict(citations([{ ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] }, { ok: false, reason: 'text' }]), [step(1)]).label).toBe('1 of 2 citations checked');
  });

  it('is verified only when the answer is complete, every citation passed and no sentence lacks one', () => {
    const ok: CitationsEvent['results'][number] = { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] };
    const cited = { text: 'A transfer fee is $5.', refs: [0] };
    const uncited = { text: ' Use strong passwords.', refs: [] };
    const run = (overrides: Partial<CitationsEvent>) => {
      const { tone, label } = verdict({ ...citations([ok]), segments: [cited], ...overrides }, [step(1)]);
      return [tone, label];
    };
    expect(run({})).toEqual(['verified', '1 of 1 citations checked']);
    expect(run({ segments: [cited, uncited] })).toEqual(['warning', '1 of 1 citations checked · 1 sentence without a citation']);
    expect(run({ status: 'cut_off' })).toEqual(['warning', 'cut off · 1 of 1 citations checked']);
    const unclosed = { text: ' Refunds take 10 days', refs: [] };
    expect(run({ status: 'cut_off', segments: [cited, unclosed] })).toEqual(['warning', 'cut off · 1 of 1 citations checked']);
    expect(run({ status: 'cut_off', stopped: 'spending', segments: [cited, unclosed] })).toEqual(['warning', 'cut off · 1 of 1 citations checked · 1 sentence without a citation']);
    expect(run({ status: 'cut_off', segments: [cited, uncited, uncited] })).toEqual(['warning', 'cut off · 1 of 1 citations checked · 2 sentences without a citation']);
    expect(run({ results: [ok, { ok: false, reason: 'text' }] })).toEqual(['warning', '1 of 2 citations checked']);
    expect(run({ results: [{ ok: false, reason: 'text' }], status: 'cut_off' })).toEqual(['failed', 'cut off · 0 of 1 citations checked']);
    expect(run({ results: [], segments: [{ text: 'The documents do not cover this.', refs: [] }] })).toEqual(['neutral', 'no citations']);
    expect(run({ results: [], segments: [uncited] })).toEqual(['warning', 'no citations · 1 sentence without a citation']);
  });

  it('says so, and is never green or neutral, when no search ran', () => {
    const notCovered: CitationsEvent = { ...citations([]), segments: [{ text: 'The documents do not cover this.', refs: [] }] };
    const ok: CitationsEvent['results'][number] = { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] };
    expect(verdict(notCovered, [])).toMatchObject({ tone: 'warning', label: 'answered without searching · no citations' });
    expect(verdict({ ...notCovered, status: 'cut_off' }, [])).toMatchObject({ tone: 'warning', label: 'cut off · answered without searching · no citations' });
    expect(verdict(citations([ok]), [])).toMatchObject({ tone: 'warning', label: 'answered without searching · 1 of 1 citations checked' });
    expect(verdict(citations([{ ok: false, reason: 'index' }]), [])).toMatchObject({ tone: 'failed', label: 'answered without searching · 0 of 1 citations checked' });
  });

  it.each([
    ['no step at all', [], false],
    ['only the document list', [step(1, 'list_documents')], false],
    ['only a search that was refused', [step(1, 'search_documents', { error: 'None of the requested document_ids are in scope.' })], false],
    ['only neighbours of a guessed passage', [step(1, 'read_neighbours', { hits: [{ file: 'a.md', locator: 'p. 1', score: null }] })], false],
    ['a search that found nothing', [step(1)], true],
    ['a keyword search after a refused one', [step(1, 'search_documents', { error: 'Invalid input' }), step(2, 'keyword_search')], true],
  ])('reads %s as searched or not', (_name, steps, expected) => {
    expect(searched(steps)).toBe(expected);
  });

  it('shows one marker per excerpt and one red marker per failed citation', () => {
    expect(markers(event, [0, 1, 2, 3])).toEqual([
      { kind: 'checked', n: 1 },
      { kind: 'unchecked', reason: 'text' },
      { kind: 'checked', n: 2 },
    ]);
    expect(markers(event, [9])).toEqual([{ kind: 'unchecked', reason: 'index' }]);
  });
});
