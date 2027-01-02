import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CitationCheck, Excerpt } from '../lib/agent/citations';
import type { StepEvent } from '../lib/agent/loop';
import type { Notice } from '../lib/notice';
import { initialRun, passages, type CitationsEvent, type RunState } from '../lib/run-state';
import { AnswerPanel } from './answer-panel';
import { DocumentsPanel } from './documents-panel';
import { EarlierQuestions, type EarlierQuestion } from './earlier-questions';
import { ExcerptsPanel } from './excerpts-panel';
import { Timeline } from './timeline';
import { Workspace } from './workspace';

const STATUS = 'Reading the passages and writing the answer…';
const step = (overrides: Partial<StepEvent> = {}): StepEvent => ({
  type: 'step',
  round: 1,
  reason: '',
  tool: 'search_documents',
  input: { query: 'cancel' },
  hits: [{ file: 'a.md', locator: 'p. 1', score: 0.6123 }],
  ...overrides,
});

describe('AnswerPanel status line', () => {
  const answer = (run: RunState, running: boolean, problem?: Notice) => renderToStaticMarkup(<AnswerPanel run={run} running={running} problem={problem} />);
  const afterFirstStep: RunState = { ...initialRun, steps: [step()] };
  const citations: CitationsEvent = { type: 'citations', status: 'complete', segments: [{ text: 'Thirty minutes.', refs: [] }], results: [], excerpts: [] };

  it('shows between the first step and the answer while no streamed text is showing', () => {
    expect(answer(afterFirstStep, true)).toContain(STATUS);
  });

  it('is absent before the first step, while text streams, and after the answer, an error or a problem', () => {
    expect(answer(initialRun, true)).not.toContain(STATUS);
    expect(answer({ ...afterFirstStep, pending: 'Thirty min' }, true)).not.toContain(STATUS);
    expect(answer({ ...afterFirstStep, pending: 'Thirty min' }, true)).toContain('Thirty min');
    expect(answer({ ...afterFirstStep, citations }, true)).not.toContain(STATUS);
    expect(answer({ ...afterFirstStep, error: { type: 'error', message: 'Overloaded', excerpts: [] } }, true)).not.toContain(STATUS);
    expect(answer(afterFirstStep, true, { message: 'The connection was lost.', limit: false })).not.toContain(STATUS);
    expect(answer(afterFirstStep, false)).not.toContain(STATUS);
  });
});

describe('AnswerPanel problems and errors', () => {
  const answer = (run: RunState, problem?: Notice) => renderToStaticMarkup(<AnswerPanel run={run} running={false} problem={problem} />);
  const sentence = 'You can try again at 15:00.';

  it('shows a limit in the neutral box with its reset sentence, not the red one', () => {
    const html = answer(initialRun, { message: `This demo takes 15 questions an hour from each visitor, and you've reached that. ${sentence}`, limit: true });
    expect(html).toContain('You can try again at 15:00.');
    expect(html).toContain('border-zinc-300');
    expect(html).not.toMatch(/bg-red-50|text-red-800/);
  });

  it('keeps any other problem in the red box', () => {
    const html = answer(initialRun, { message: 'The request failed (HTTP 500).', limit: false });
    expect(html).toContain('bg-red-50');
    expect(html).toContain('The request failed (HTTP 500).');
  });

  it('shows the visitor sentence under "No answer generated." in the red box', () => {
    const message = 'The demo has reached its spending limit for now. Please try again later.';
    const html = answer({ ...initialRun, error: { type: 'error', message, excerpts: [] } });
    expect(html).toContain('No answer generated.');
    expect(html).toContain(message);
    expect(html).toContain('bg-red-50');
    expect(html).not.toContain('{');
  });
});

describe('AnswerPanel excerpts-only answer', () => {
  const problem: Notice = { message: "The demo's question budget for today is used up. You can try again at 02:00.", limit: true };
  const excerpt: Excerpt = { n: 1, chunkId: '10', documentId: 'd', file: 'a.md', locator: 'Cancellation', sourceUrl: null, blocks: [{ text: 'Thirty minutes.', cited: false }] };
  const answer = (excerpts: Excerpt[]) =>
    renderToStaticMarkup(
      <AnswerPanel run={{ ...initialRun, steps: [step()], excerptsOnly: excerpts }} running={false} problem={problem} />,
    );

  it('is labelled as excerpts in the amber badge, under the limit notice, with no citation count', () => {
    const html = answer([excerpt]);
    expect(html).toContain('You can try again at 02:00.');
    expect(html).toContain('>excerpts, not a written answer<');
    expect(html).toContain('They may not answer your question.');
    expect(html).toContain('amber');
    expect(html).not.toMatch(/green|emerald|citations? checked|no citations|bg-red-50/);
  });

  it('says so when the search found nothing', () => {
    expect(answer([])).toContain('found no matching passage');
    expect(answer([])).not.toContain('closest matches');
  });

  it('says there is no passage to show, not the idle hint and not that nothing was found, when there is neither an answer nor a passage', () => {
    const html = renderToStaticMarkup(<ExcerptsPanel excerpts={[]} noAnswer />);
    expect(html).toContain('No passage to show. The steps list what any search found.');
    expect(html).not.toContain('appear here');
  });

  it('shows whole passages with nothing highlighted, under a heading that says no answer was generated', () => {
    const html = renderToStaticMarkup(<ExcerptsPanel excerpts={[excerpt]} noAnswer />);
    expect(html).toContain('Retrieved passages (no answer generated)');
    expect(html).toContain('Thirty minutes.');
    expect(html).not.toContain('<mark');
  });
});

describe('DocumentsPanel upload notice', () => {
  const panel = (uploadError: Notice) =>
    renderToStaticMarkup(<DocumentsPanel documents={[]} selected={new Set()} onToggle={() => {}} onToggleAll={() => {}} onUpload={() => {}} onDelete={() => {}} uploading={false} uploadError={uploadError} />);

  it('shows an upload limit in neutral text and any other upload problem in red', () => {
    const limit = panel({ message: 'This demo takes 10 uploads a day from each visitor, and you\'ve reached that. You can try again tomorrow at 02:00.', limit: true });
    expect(limit).toContain('text-zinc-600');
    expect(limit).toContain('You can try again tomorrow at 02:00.');
    expect(limit).not.toContain('text-red-700');
    const other = panel({ message: 'The file is larger than 4 MB.', limit: false });
    expect(other).toContain('text-red-700');
  });
});

describe('AnswerPanel citation header and markers', () => {
  const STOPPED = 'This answer stopped before the end and may leave parts of the question out.';
  const UNSEARCHED = 'Claude did not search the documents for this answer.';
  const NOT_CHECKED = 'This answer has no checked citation. Treat it as unverified.';
  const checked: CitationCheck = { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] };
  const failed: CitationCheck = { ok: false, reason: 'text' };
  const answer = (results: CitationCheck[], segments: CitationsEvent['segments'], status: CitationsEvent['status'] = 'complete', steps = [step()], stopped?: CitationsEvent['stopped']) =>
    renderToStaticMarkup(<AnswerPanel run={{ ...initialRun, steps, citations: { type: 'citations', status, stopped, segments, results, excerpts: [] } }} running={false} />);
  const badge = (html: string, text: string) => html.match(new RegExp(`<span class="([^"]*)">${text}</span>`))?.[1];
  const count = (html: string, needle: string) => html.split(needle).length - 1;

  it('shows a failed citation as an "unchecked" badge that carries the reason, with no [n] link', () => {
    const html = answer([failed], [{ text: 'Thirty minutes.', refs: [0] }]);
    expect(count(html, '>unchecked<')).toBe(1);
    expect(html).toContain('title="The check failed: text"');
    expect(html).not.toContain('href="#excerpt-');
  });

  it('counts one checked and one failed citation, with one [n] link and one "unchecked" badge', () => {
    const html = answer([checked, failed], [{ text: 'First.', refs: [0] }, { text: ' Second.', refs: [1] }]);
    expect(badge(html, '1 of 2 citations checked')).toContain('bg-amber-50');
    expect(count(html, 'href="#excerpt-1"')).toBe(1);
    expect(count(html, 'href="#excerpt-')).toBe(1);
    expect(count(html, '>unchecked<')).toBe(1);
    expect(html).not.toContain(NOT_CHECKED);
  });

  it('shows a red badge and the red box when citations were given and none was checked', () => {
    const html = answer([failed, failed], [{ text: 'Thirty minutes.', refs: [0, 1] }]);
    expect(badge(html, '0 of 2 citations checked')).toContain('bg-red-50');
    expect(html).toContain(NOT_CHECKED);
  });

  it('shows "no citations" in the neutral badge, with no red box, when nothing was cited', () => {
    const html = answer([], [{ text: 'The documents do not cover this.', refs: [] }]);
    const classes = badge(html, 'no citations');
    expect(classes).toContain('text-zinc-700');
    expect(classes).not.toMatch(/red|emerald/);
    expect(html).not.toContain(NOT_CHECKED);
    expect(html).not.toContain('bg-red-50');
    expect(html).not.toContain('citations checked');
  });

  it('is green when the answer is complete and every sentence is cited', () => {
    const html = answer([checked], [{ text: 'Thirty minutes.', refs: [0] }]);
    expect(badge(html, '1 of 1 citations checked')).toContain('bg-emerald-50');
    expect(html).not.toContain('>no citation<');
    expect(html).not.toContain(STOPPED);
  });

  it('puts the cut-off warning in the badge of an answer that cites nothing', () => {
    const html = answer([], [{ text: 'The documents do not cover this. The', refs: [] }], 'cut_off');
    expect(badge(html, 'cut off · no citations')).toContain('bg-amber-50');
    expect(html).toContain(STOPPED);
  });

  it('says searching stopped, not the answer, when the question reached its spending limit', () => {
    const html = answer([checked], [{ text: 'Thirty minutes.', refs: [0] }], 'cut_off', [step()], 'spending');
    expect(badge(html, 'cut off · 1 of 1 citations checked')).toContain('bg-amber-50');
    expect(html).toContain('Searching stopped at the spending limit for one question, so this answer may leave parts of the question out.');
    expect(html).not.toContain(STOPPED);
  });

  it("marks the uncited security tip and turns the badge amber (the answer recorded for Yuval's test 6)", () => {
    const html = answer(
      [checked, checked, { ...checked, excerpt: 2 }, checked],
      [
        { text: "Mojaloop's Account Lookup Service (ALS) is a generic central-service component of core Mojaloop. It provides routing and alignment to the Mojaloop API Specification", refs: [0] },
        { text: ', and ', refs: [] },
        { text: 'supports multiple look-up registries (Oracles)', refs: [1] },
        { text: '. It implements use-cases including ', refs: [] },
        { text: 'Participant Look-up, Party Look-up, and managing Participants Registry information', refs: [2] },
        { text: ', and in effect acts as ', refs: [] },
        { text: 'a switch with a persistence store for managing routing rules and configuration', refs: [3] },
        { text: '.\n\nFor general security, use strong, unique passwords with multi-factor authentication and keep your software up to date.', refs: [] },
      ],
    );
    expect(badge(html, '4 of 4 citations checked · 1 sentence without a citation')).toContain('bg-amber-50');
    expect(html).not.toContain('bg-emerald-50');
    expect(html).toMatch(/keep your software up to date\.<\/span><span><span class="[^"]*bg-amber-50[^"]*" title="No passage is cited for this sentence\.">no citation<\/span>/);
    expect(count(html, '>no citation<')).toBe(1);
  });

  it("warns in the badge and in a line of its own when the answer was cut off (the ending recorded for Yuval's test 9)", () => {
    const html = answer(
      Array.from({ length: 34 }, () => checked),
      [
        { text: '## 2. Fee disclosure rules\n- **CFPB Compliance Guide:** ', refs: [] },
        { text: 'Amounts disclosed must generally be exact.', refs: Array.from({ length: 34 }, (_, i) => i) },
        { text: '\n- **CFPB Examination Procedures:** These turn the', refs: [] },
      ],
      'cut_off',
    );
    expect(badge(html, 'cut off · 34 of 34 citations checked')).toContain('bg-amber-50');
    expect(html).not.toContain('bg-emerald-50');
    expect(html).toContain(STOPPED);
    expect(html).not.toContain('>no citation<');
  });

  it('marks an uncited table row inside its last cell and keeps the table', () => {
    const html = answer([checked], [{ text: '| Rule | Limit |\n|---|---|\n| Regulation E | 30 minutes', refs: [0] }, { text: ' |\n| PSD2 | 13 months |', refs: [] }]);
    expect(html.match(/<td /g)).toHaveLength(4);
    expect(html.split('<td').find((cell) => cell.includes('13 months'))).toContain('>no citation<');
    expect(count(html, '>no citation<')).toBe(1);
  });

  it('warns in the badge and in a line of its own when Claude answered without searching', () => {
    const segments = [{ text: 'The documents do not cover this.', refs: [] }];
    const html = answer([], segments, 'complete', []);
    expect(badge(html, 'answered without searching · no citations')).toContain('bg-amber-50');
    expect(html).toContain(UNSEARCHED);
    expect(answer([], segments)).not.toContain(UNSEARCHED);
  });

  it('shows a declined answer as the declined message with no badge', () => {
    const html = answer([], [], 'declined', []);
    expect(html).not.toContain(UNSEARCHED);
    expect(html).toContain('Claude declined to answer this question.');
    expect(html).not.toMatch(/no citations|citations checked|rounded-full/);
    expect(html).not.toContain(NOT_CHECKED);
  });
});

describe("AnswerPanel formatting of the model's text", () => {
  const checked: CitationCheck = { ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] };
  const answer = (segments: CitationsEvent['segments'], results: CitationCheck[] = []) =>
    renderToStaticMarkup(<AnswerPanel run={{ ...initialRun, steps: [step()], citations: { type: 'citations', status: 'complete', segments, results, excerpts: [] } }} running={false} />);

  it('shows a heading line as a bold paragraph, without its markers or a heading element', () => {
    const html = answer([{ text: '## Summary\nA sender has 30 minutes to cancel.', refs: [] }]);
    expect(html).not.toContain('#');
    expect(html.match(/<h[1-6]/g)).toEqual(['<h2']);
    expect(html).toMatch(/<p class="[^"]*font-semibold[^"]*"><span>Summary<\/span><\/p>/);
    expect(html).toContain('<span>A sender has 30 minutes to cancel.</span>');
  });

  it('shows a table split across segments as one table, with the separator hidden and the citation marker in its cell', () => {
    const html = answer(
      [
        { text: 'Fees:\n| Fee | Amount |\n|---|---|\n| **Transfer** | $5 ', refs: [0] },
        { text: '|\n| Exchange rate | 1% |', refs: [] },
      ],
      [checked],
    );
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html.match(/<th /g)).toHaveLength(2);
    expect(html.match(/<td /g)).toHaveLength(4);
    expect(html).not.toMatch(/---|\|/);
    expect(html).toContain('<strong>Transfer</strong>');
    expect(html.split('<td').find((cell) => cell.includes('$5'))?.split('</td>')[0]).toContain('href="#excerpt-1"');
    expect(html).toMatch(/<div class="[^"]*overflow-x-auto[^"]*"><table/);
  });

  it('keeps a single line with a pipe as a paragraph', () => {
    for (const text of ['Fees | Taxes', '| Fees | Taxes |']) {
      const html = answer([{ text, refs: [] }]);
      expect(html).not.toContain('<table');
      expect(html).toMatch(/<p [^>]*><span>\|? ?Fees \| Taxes/);
    }
  });

  it.each([
    ['Its quote model [holds these fields](#):', 'Its quote model holds these fields:'],
    ['- **[Article 78](https://example.org/psd2)** sets the [time of receipt](#).', '<strong>Article 78</strong> sets the time of receipt.'],
    ['| Rule | Source |\n|---|---|\n| Receipt | [Article 78]() |', '<span> Article 78 </span>'],
  ])('shows a link Claude wrote as its text, without the target: %s', (text, shown) => {
    const html = answer([{ text, refs: [] }]);
    expect(html).toContain(shown);
    expect(html).not.toMatch(/\]\(|example\.org|<a /);
  });

  it('keeps brackets and parentheses that are not a link', () => {
    const text = 'Under § 1005.33 [the provider] (the sender) and [the payer](see Article 64) agree.';
    expect(answer([{ text, refs: [] }])).toContain(text);
  });

  it('joins an indented list item to the list of its neighbours', () => {
    const html = answer([{ text: '- one\n  - two', refs: [] }]);
    expect(html.match(/<ul/g)).toHaveLength(1);
    expect(html.match(/<li>/g)).toHaveLength(2);
  });
});

describe('Timeline with no steps', () => {
  const timeline = (running: boolean, answered: boolean) => renderToStaticMarkup(<Timeline steps={[]} running={running} answered={answered} />);

  it('says that no search ran once an answer arrived, and not before', () => {
    expect(timeline(false, true)).toContain('No search ran for this question.');
    expect(timeline(false, false)).toContain('Searches appear here as they happen.');
    expect(timeline(true, false)).not.toMatch(/No search ran|Searches appear/);
  });
});

describe('Timeline score labels', () => {
  const timeline = (steps: StepEvent[]) => renderToStaticMarkup(<Timeline steps={steps} running={false} answered={false} />);

  it('labels search_documents scores as similarity and keyword scores as keyword rank', () => {
    expect(timeline([step()]).replace(/<[^>]*>/g, '')).toContain('p. 1 similarity 0.612');
    expect(timeline([step({ tool: 'keyword_search', input: { terms: 'refund' }, hits: [{ file: 'b.txt', locator: 'lines 1–4', score: 0.2512 }] })])).toContain('keyword rank 0.251');
  });

  it('labels the scores of a keyword fallback as keyword rank', () => {
    const html = timeline([step({ fallback: 'keyword', fallbackReason: 'Voyage is down', hits: [{ file: 'b.txt', locator: 'lines 1–4', score: 0.18 }] })]);
    expect(html).toContain('keyword rank 0.180');
    expect(html).not.toContain('similarity');
  });

  it('shows no score for read_neighbours', () => {
    const html = timeline([step({ tool: 'read_neighbours', input: { chunk_id: '7' }, hits: [{ file: 'a.md', locator: 'p. 2', score: null }] })]);
    expect(html).toContain('a.md · p. 2');
    expect(html).not.toMatch(/similarity|keyword rank/);
  });
});

describe('ExcerptsPanel', () => {
  const excerpt = (file: string, blocks: Excerpt['blocks']): Excerpt => ({ n: 1, chunkId: '1', documentId: 'd', file, locator: '§ Intro', sourceUrl: null, blocks });
  const blocks = [
    { text: '**Note:** see [Generic Transaction Patterns](#generic-transaction-patterns).', cited: true },
    { text: 'Use `Lookup Participant Information`. <br /> Then wait.', cited: false },
    { text: '##### 3.2.1 Heading', cited: true },
  ];
  const panel = (file: string) => renderToStaticMarkup(<ExcerptsPanel excerpts={[excerpt(file, blocks)]} noAnswer={false} />);

  it('renders inline Markdown in .md excerpts and keeps the cited blocks highlighted', () => {
    const html = panel('generic-transaction-patterns.md');
    expect(html).toContain('<strong>Note:</strong> see Generic Transaction Patterns.');
    expect(html).toContain('<code class="rounded bg-zinc-100 px-1 font-mono text-[0.9em] dark:bg-zinc-800">Lookup Participant Information</code>');
    expect(html).toContain('<br/>');
    expect(html).toContain('3.2.1 Heading');
    expect(html).not.toMatch(/\*\*|\]\(|<br \/>|#####/);
    const [shown, whole] = html.split('<details');
    expect(shown.match(/<mark /g)).toHaveLength(2);
    expect(whole.match(/<mark /g)).toHaveLength(2);
  });

  it('renders <sup> footnote markers in .md excerpts as superscript, with a link inside shown as its text', () => {
    const marked = [{ text: 'Interledger Payment Request protocol<sup>[1](https://interledger.org/rfcs/0011-interledger-payment-request)</sup>(ILP) and <sup>2</sup> more.', cited: false }];
    const html = renderToStaticMarkup(<ExcerptsPanel excerpts={[excerpt('generic-transaction-patterns.md', marked)]} noAnswer={false} />);
    expect(html).toContain('Interledger Payment Request protocol<sup>1</sup>(ILP) and <sup>2</sup> more.');
    expect(html).not.toMatch(/&lt;|\]\(/);
    expect(renderToStaticMarkup(<ExcerptsPanel excerpts={[excerpt('regulation-e-subpart-b.txt', marked)]} noAnswer={false} />)).toContain('&lt;sup&gt;2&lt;/sup&gt;');
  });

  it('links a PDF excerpt to its cited page and any other file to the document', () => {
    const link = (file: string, locator: string) =>
      renderToStaticMarkup(<ExcerptsPanel excerpts={[{ ...excerpt(file, blocks), locator, sourceUrl: 'https://example.org/source' }]} noAnswer={false} />).match(/href="([^"]*)"/)?.[1];
    expect(link('guide.pdf', 'p. 12')).toBe('https://example.org/source#page=12');
    expect(link('regulation-e-subpart-b.txt', 'lines 1–4')).toBe('https://example.org/source');
    expect(link('settlement-basic-concepts.md', '§ Intro')).toBe('https://example.org/source');
  });

  it('shows the stored text of other files as it is', () => {
    const html = panel('regulation-e-subpart-b.txt');
    expect(html).toContain('**Note:** see [Generic Transaction Patterns](#generic-transaction-patterns).');
    expect(html).toContain('##### 3.2.1 Heading');
    expect(html).not.toContain('<strong>');
  });

  const LEAD = '<span class="text-zinc-500 dark:text-zinc-400">';
  const GAP = '<span class="select-none text-zinc-500 dark:text-zinc-400">… </span>';
  const shown = (file: string, cited: boolean[], texts: string[]) => {
    const html = renderToStaticMarkup(<ExcerptsPanel excerpts={[excerpt(file, texts.map((text, i) => ({ text, cited: cited[i] })))]} noAnswer={false} />);
    const [snippet, whole = ''] = html.split('<details');
    return { snippet, whole };
  };
  const RULE = ['Fees are listed in section 4.', 'A transfer fee is $5.', 'This fee is waived for members.', 'Refunds take 10 days.'];

  it('shows the sentence before a cited sentence that opens with "This", greyed and outside the highlight, with gaps as ellipses', () => {
    const { snippet, whole } = shown('rule.txt', [false, false, true, false], RULE);
    expect(snippet).toContain(`${GAP}${LEAD}A transfer fee is $5. </span><mark`);
    expect(snippet).toContain('This fee is waived for members. </mark>');
    expect(snippet.indexOf('</mark>')).toBeLessThan(snippet.lastIndexOf(GAP));
    expect(snippet).not.toMatch(/Fees are listed|Refunds take/);
    expect(snippet.match(/<mark /g)).toHaveLength(1);
    expect(whole).toContain('Show whole passage');
    for (const text of RULE) expect(whole).toContain(text);
    expect(whole).not.toContain(LEAD);
  });

  it('adds no lead-in when the cited sentence opens on its own', () => {
    const { snippet } = shown('rule.txt', [false, false, true, false], [RULE[0], RULE[1], 'Members pay no fee.', RULE[3]]);
    expect(snippet).not.toContain(LEAD);
    expect(snippet).not.toContain('A transfer fee');
    expect(snippet).toContain(`<p class="leading-relaxed text-zinc-700 dark:text-zinc-300 [:has(&gt;details[open])&gt;&amp;]:hidden">${GAP}<mark`);
    expect(snippet.split(GAP)).toHaveLength(3);
  });

  it.each([
    ['It', 'It applies to every transfer.'],
    ['However', 'However, members pay nothing.'],
    ['these', 'these fees are capped.'],
    ['For example', 'For example, a $50 transfer costs $5.'],
    ['bold Markdown', '**However**, members pay nothing.'],
    ['a list marker', '- They are refunded in full.'],
    ['a numbered list marker', '1. This applies to cards.'],
    ['a lettered list marker', 'a) It ends on the 10th.'],
    ['a plus list marker', '+ Such transfers are free.'],
    ['a link', '[This section](#fees) applies.'],
    ['an apostrophe', "It's capped at $10."],
  ])('treats a sentence opening with %s as needing its lead-in', (_, text) => {
    const { snippet } = shown('rule.md', [false, false, true, false], [RULE[0], RULE[1], text, RULE[3]]);
    expect(snippet).toContain(`${LEAD}A transfer fee is $5. </span><mark`);
  });

  it('does not take a word that only starts with one of those words as a lead-in cue', () => {
    expect(shown('rule.txt', [false, false, true, false], [RULE[0], RULE[1], 'Items over $500 need approval.', RULE[3]]).snippet).not.toContain(LEAD);
    for (const text of ['Thistle Bank charges $5.', 'IT systems must log access.', 'So-called push payments are covered.', 'THIS PART applies.', 'And/or both apply.'])
      expect(shown('rule.txt', [false, false, true, false], [RULE[0], RULE[1], text, RULE[3]]).snippet).not.toContain(LEAD);
  });

  it('adds no lead-in at the start of the chunk or when the sentence before is cited too', () => {
    const first = shown('rule.txt', [true, false, false, false], ['This fee is waived.', ...RULE.slice(1)]).snippet;
    expect(first).not.toContain(LEAD);
    expect(first).toContain('[:has(&gt;details[open])&gt;&amp;]:hidden"><mark');
    const both = shown('rule.txt', [false, true, true, false], RULE).snippet;
    expect(both).not.toContain(LEAD);
    expect(both.match(/<mark /g)).toHaveLength(2);
    expect(both.match(/… <\/span>/g)).toHaveLength(2);
  });

  it('greys the lead-in and offers the toggle when the lead-in is the only uncited sentence', () => {
    const { snippet, whole } = shown('rule.txt', [false, true], ['A transfer fee is $5.', 'This fee is waived for members.']);
    expect(snippet).toContain(`${LEAD}A transfer fee is $5. </span><mark`);
    expect(snippet).not.toContain(GAP);
    expect(whole).toContain('Show whole passage');
  });

  it('shows the whole chunk with no toggle when every sentence is cited or none is', () => {
    for (const cited of [[true, true, true, true], [false, false, false, false]]) {
      const { snippet, whole } = shown('rule.txt', cited, RULE);
      expect(whole).toBe('');
      expect(snippet).not.toContain('Show whole passage');
      expect(snippet).not.toContain(GAP);
      for (const text of RULE) expect(snippet).toContain(text);
    }
  });

  const BEFORE = 'The passages behind each checked citation appear here, with the cited sentences highlighted.';
  const CITES_NONE = 'This answer cites no passage, so there is no excerpt to show. The steps show any searches that ran.';
  const NONE_PASSED = "None of this answer's citations passed the check, so no excerpt is shown.";
  const DECLINED = 'Claude declined to answer, so there is no excerpt to show.';
  const ended = (status: CitationsEvent['status'], results: CitationCheck[], excerpts: Excerpt[] = []): CitationsEvent => ({ type: 'citations', status, segments: [], results, excerpts });
  const empty = (citations?: CitationsEvent) => renderToStaticMarkup(<ExcerptsPanel excerpts={citations?.excerpts ?? []} noAnswer={false} citations={citations} />).replaceAll('&#x27;', "'");

  it.each([
    ['before any answer', undefined, BEFORE],
    ['after an answer that cites nothing', ended('complete', []), CITES_NONE],
    ['after a cut-off answer that cites nothing', ended('cut_off', []), CITES_NONE],
    ['after an answer whose citations all failed the check', ended('complete', [{ ok: false, reason: 'text' }, { ok: false, reason: 'index' }]), NONE_PASSED],
    ['after Claude declined', ended('declined', []), DECLINED],
  ])('says why there is nothing to show %s', (_name, citations, message) => {
    const html = empty(citations);
    expect(html).toContain(message);
    for (const other of [BEFORE, CITES_NONE, NONE_PASSED, DECLINED].filter((text) => text !== message)) expect(html).not.toContain(other);
  });

  it('shows none of those messages when there are excerpts', () => {
    const html = empty(ended('complete', [{ ok: true, excerpt: 1, chunkId: '1', blocks: [0, 1] }], [excerpt('rule.txt', [{ text: 'Cancel within 30 minutes.', cited: true }])]));
    for (const message of [BEFORE, CITES_NONE, NONE_PASSED, DECLINED]) expect(html).not.toContain(message);
    expect(html).toContain('Cancel within 30 minutes.');
  });
});

describe('EarlierQuestions', () => {
  const excerpt: Excerpt = { n: 1, chunkId: '10', documentId: 'd', file: 'a.md', locator: 'Cancellation', sourceUrl: null, blocks: [{ text: 'Cancel within 30 minutes.', cited: true }] };
  const answered = (question: string): EarlierQuestion => ({
    question,
    run: {
      ...initialRun,
      steps: [step()],
      citations: { type: 'citations', status: 'complete', segments: [{ text: 'Thirty minutes.', refs: [0] }], results: [{ ok: true, excerpt: 1, chunkId: '10', blocks: [0, 1] }], excerpts: [excerpt] },
    },
  });
  const list = (...earlier: EarlierQuestion[]) => renderToStaticMarkup(<EarlierQuestions earlier={earlier} />);

  it('renders nothing before there is an earlier question', () => {
    expect(list()).toBe('');
  });

  it('keeps each question with its answer, badge, steps and excerpts, oldest first', () => {
    const html = list(answered('How long to cancel?'), answered('And for a card?'));
    expect(html.indexOf('How long to cancel?')).toBeLessThan(html.indexOf('And for a card?'));
    for (const text of ['Thirty minutes.', '1 of 1 citations checked', 'Steps (1)', 'Cancel within 30 minutes.']) expect(html.split(text)).toHaveLength(3);
  });

  it('gives every excerpt its own id, apart from the current answer, and links each marker to the excerpt of its own question', () => {
    const html = list(answered('One?'), answered('Two?')) + renderToStaticMarkup(<ExcerptsPanel {...passages(answered('Three?').run)} />);
    const ids = [...html.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id);
    expect(ids).toEqual(['question-1', 'question-1-excerpt-1', 'question-2', 'question-2-excerpt-1', 'excerpt-1']);
    expect([...html.matchAll(/href="#([^"]*excerpt[^"]*)"/g)].map(([, id]) => id)).toEqual(['question-1-excerpt-1', 'question-2-excerpt-1']);
  });

  it('is not a live region, names each region after its question and nests its headings under the question', () => {
    const html = list(answered('One?'), answered('Two?'));
    expect(html).not.toContain('aria-live');
    const labels = [...html.matchAll(/aria-label="([^"]*)"/g)].map(([, label]) => label);
    expect(labels).toContain('Answer to question 2');
    expect(new Set(labels).size).toBe(labels.length);
    expect([...html.matchAll(/<h(\d)/g)].map(([, level]) => level).join('')).toBe('2344344');
  });

  it('keeps the limit notice and the passages of an excerpts-only answer', () => {
    const html = list({ question: 'One?', run: { ...initialRun, steps: [step()], excerptsOnly: [excerpt] }, problem: { message: 'The budget for today is used up.', limit: true } });
    for (const text of ['The budget for today is used up.', 'excerpts, not a written answer', 'Retrieved passages (no answer generated)', 'Cancel within 30 minutes.']) expect(html).toContain(text);
  });

  it('says no search ran, not that searches will appear, when the question failed before its first step', () => {
    const html = list({ question: 'One?', run: { ...initialRun, error: { type: 'error', message: 'Overloaded', excerpts: [] } } });
    expect(html).toContain('No search ran for this question.');
    expect(html).not.toContain('Searches appear here');
  });

  it('keeps the error and the passages of a question that got no answer', () => {
    const html = list({ question: 'One?', run: { ...initialRun, steps: [step()], error: { type: 'error', message: 'Overloaded', excerpts: [excerpt] } } });
    for (const text of ['No answer generated.', 'Overloaded', 'Cancel within 30 minutes.']) expect(html).toContain(text);
  });
});

describe('Workspace header and footer', () => {
  const html = renderToStaticMarkup(<Workspace env="sandbox" examples={[]} initialDocuments={[]} />);

  it('links the repository and explains how the answers are checked', () => {
    expect(html).toContain('href="https://github.com/privlin-lgtm/cited-rag-agent"');
    expect(html).toContain('Claude searches the documents with tools and cites passages; each citation is checked against the stored text before it is marked checked.');
  });

  it('links the intent, spec and plan on the default branch', () => {
    for (const file of ['intent', 'spec', 'plan']) expect(html).toContain(`href="https://github.com/privlin-lgtm/cited-rag-agent/blob/HEAD/intent/2026-10-07-mvp/${file}.md"`);
    expect(html).not.toContain('blob/master');
  });

  it('puts the answer, then the excerpts, then the documents in the markup, the order a phone shows, with no CSS order', () => {
    const at = (label: string) => html.indexOf(`<section aria-label="${label}"`);
    expect(at('What the agent did')).toBeGreaterThan(html.indexOf('id="question"'));
    expect(at('Answer')).toBeGreaterThan(at('What the agent did'));
    expect(at('Excerpts')).toBeGreaterThan(at('Answer'));
    expect(at('Documents')).toBeGreaterThan(at('Excerpts'));
    expect(html).not.toMatch(/\border-\d/);
  });
});
