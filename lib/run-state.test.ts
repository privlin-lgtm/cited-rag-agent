import { describe, expect, it } from 'vitest';
import { checkedCount, initialRun, markers, reduce, verdict, type CitationsEvent, type RunState, type WireEvent } from './run-state';

const step = (round: number, tool = 'search_documents'): WireEvent => ({ type: 'step', round, reason: '', tool, input: {}, hits: [] });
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

  it('replaces the pending text with the citation segments, and drops it on an error', () => {
    const event = citations([]);
    expect(play([{ type: 'answer', text: 'Draft' }, event]).citations).toBe(event);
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
    expect(verdict(event).label).toBe('3 of 4 citations checked');
  });

  it('words the badge "no citations" when nothing was cited, and counts once something was', () => {
    expect(verdict(citations([])).label).toBe('no citations');
    expect(verdict(citations([{ ok: false, reason: 'text' }])).label).toBe('0 of 1 citations checked');
    expect(verdict(citations([{ ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] }, { ok: false, reason: 'text' }])).label).toBe('1 of 2 citations checked');
  });

  it('is verified only when the answer is complete, every citation passed and no sentence lacks one', () => {
    const ok: CitationsEvent['results'][number] = { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] };
    const cited = { text: 'A transfer fee is $5.', refs: [0] };
    const uncited = { text: ' Use strong passwords.', refs: [] };
    const run = (overrides: Partial<CitationsEvent>) => {
      const { tone, label } = verdict({ ...citations([ok]), segments: [cited], ...overrides });
      return [tone, label];
    };
    expect(run({})).toEqual(['verified', '1 of 1 citations checked']);
    expect(run({ segments: [cited, uncited] })).toEqual(['warning', '1 of 1 citations checked · 1 sentence without a citation']);
    expect(run({ status: 'cut_off' })).toEqual(['warning', 'cut off · 1 of 1 citations checked']);
    expect(run({ status: 'cut_off', segments: [cited, uncited, uncited] })).toEqual(['warning', 'cut off · 1 of 1 citations checked · 2 sentences without a citation']);
    expect(run({ results: [ok, { ok: false, reason: 'text' }] })).toEqual(['warning', '1 of 2 citations checked']);
    expect(run({ results: [{ ok: false, reason: 'text' }], status: 'cut_off' })).toEqual(['failed', 'cut off · 0 of 1 citations checked']);
    expect(run({ results: [], segments: [{ text: 'The documents do not cover this.', refs: [] }] })).toEqual(['neutral', 'no citations']);
    expect(run({ results: [], segments: [uncited] })).toEqual(['warning', 'no citations · 1 sentence without a citation']);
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
