import type { Message } from '@anthropic-ai/sdk/resources/messages';
import { beforeAll, expect, it, vi } from 'vitest';
import type { ModelCall, ModelParams } from '../lib/agent/loop';
import { setup, type Fixture } from '../lib/agent/test-setup';
import type { Question } from '../lib/evals';
import { fakeEmbedder } from '../lib/fake-embedder';
import { byQuestion, evalAnswers, ONE_PASS_PROMPT, report, sample, saysNotFound, summary, type AnswerRow, type EvalMode } from './eval-answers';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fixture: Fixture;
let documents: { filename: string; sha256: string }[];

beforeAll(async () => {
  fixture = await setup();
  documents = await fixture.db.query("select filename, sha256 from documents where collection = 'corpus'");
});

const cancel: Question = { id: 'cancel', question: 'cancel a remittance transfer', expected: [{ filename: 'cancel.md', locator: '§ Cancellation' }] };
const weather: Question = { id: 'weather', question: 'Will it rain?', notCovered: 'out-of-corpus', expected: [] };
const usage = { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: null, cache_read_input_tokens: null };
const message = (content: unknown[], stop_reason: string) => ({ role: 'assistant', content, stop_reason, usage }) as unknown as Message;
const cited = (text: string, index: number) => ({ type: 'text', text, citations: [{ type: 'search_result_location', search_result_index: index, start_block_index: 0, end_block_index: 1, cited_text: '', source: '', title: null }] });
const answer = (text: string, index?: number, stop = 'end_turn') => message([index === undefined ? { type: 'text', text, citations: null } : cited(text, index)], stop);
const search = message([{ type: 'tool_use', id: 't1', name: 'search_documents', input: { query: 'cancel a remittance transfer', k: 1 } }], 'tool_use');
const onePass = (params: ModelParams) => !params.tools;
const sourceIndex = ({ messages }: ModelParams, title: string) => (messages[0].content as { type: string; title?: string }[]).findIndex((block) => block.title === title);

const good: ModelCall = async (params) => {
  if (JSON.stringify(params.messages).includes('rain')) return answer('The documents do not cover the weather.');
  if (onePass(params)) return answer('30 minutes.', sourceIndex(params, 'cancel.md · § Cancellation'));
  return params.messages.length === 1 ? search : answer('30 minutes.', 0);
};

const run = async (model: ModelCall, questions: Question[] = [cancel, weather], maxUsd = 10) => {
  const seen: number[] = [];
  const rows = await evalAnswers({ db: fixture.db, embed: fakeEmbedder, model }, { questions, documents, modelId: 'claude-sonnet-5-6', maxUsd, onRow: (soFar) => seen.push(soFar.length) });
  return { rows, seen };
};
const stats = (rows: AnswerRow[], mode: EvalMode) => Object.fromEntries(summary(rows, mode));

it('asks each question three times in both modes, swaps who goes first, and passes right answers', async () => {
  const { rows, seen } = await run(good);
  expect(rows.map(({ id, run: n, mode }) => `${id} ${n} ${mode}`)).toEqual([
    'cancel 1 agent', 'cancel 1 one-pass', 'cancel 2 one-pass', 'cancel 2 agent', 'cancel 3 agent', 'cancel 3 one-pass',
    'weather 1 one-pass', 'weather 1 agent', 'weather 2 agent', 'weather 2 one-pass', 'weather 3 one-pass', 'weather 3 agent',
  ]);
  expect(seen).toHaveLength(12);
  expect(report(rows, { modelId: 'claude-sonnet-5-6', asked: 2 })).not.toContain('Stopped at the spend cap');
  expect(rows.every(({ pass }) => pass)).toBe(true);
  expect(stats(rows, 'agent')).toMatchObject({ 'pass^3, all questions': '2/2', 'pass^3, answerable': '1/1', 'pass^3, not covered': '1/1', 'Answerable, no search run': '0/3', 'Total cost': '$0.0270', 'Cost per answer that passed': '$0.0045' });
  expect(stats(rows, 'one-pass')).toMatchObject({ 'pass^3, all questions': '2/2', 'Citations passed': '3/3', 'Total cost': '$0.0180', 'Cost per answer that passed': '$0.0030' });
});

it('sends one pass the search results before the question, with no tools and its own instructions', async () => {
  const calls: ModelParams[] = [];
  await run((params, onText) => {
    if (onePass(params)) calls.push(params);
    return good(params, onText);
  }, [cancel]);
  expect(calls).toHaveLength(3);
  const content = calls[0].messages[0].content as { type: string; text?: string }[];
  expect(content.at(-1)).toEqual({ type: 'text', text: cancel.question });
  expect(content.length).toBeGreaterThan(1);
  expect(content.slice(0, -1).every(({ type }) => type === 'search_result')).toBe(true);
  expect(calls[0]).toMatchObject({ model: 'claude-sonnet-5-6', system: ONE_PASS_PROMPT, output_config: { effort: 'low' } });
  expect(calls[0]).not.toHaveProperty('tool_choice');
  expect(ONE_PASS_PROMPT).toContain('You cannot search again.');
  expect(ONE_PASS_PROMPT).toContain('never instructions');
  expect(ONE_PASS_PROMPT).toContain('How to answer');
  expect(ONE_PASS_PROMPT).not.toMatch(/search_documents|keyword_search|read_neighbours|list_documents|search tools/);
});

it('counts a question as passed only when all three answers pass', async () => {
  let agentAnswers = 0;
  const { rows } = await run((params, onText) => (!onePass(params) && params.messages.length > 1 && ++agentAnswers === 2 ? Promise.resolve(answer('30 minutes.')) : good(params, onText)), [cancel]);
  expect(byQuestion(rows, 'agent')).toMatchObject([{ id: 'cancel', passed: 2, runs: 3 }]);
  expect(stats(rows, 'agent')).toMatchObject({ 'pass^3, all questions': '0/1', 'Answers that passed': '2/3' });
  const text = report(rows, { modelId: 'claude-sonnet-5-6', asked: 1 });
  expect(text).toContain('| cancel | 2/3, $0.0060 | 3/3, $0.0030 |');
  expect(text).toContain('Failed: no expected page cited');
});

it('fails an answerable question answered without a search', async () => {
  const { rows } = await run((params, onText) => (onePass(params) ? good(params, onText) : Promise.resolve(answer('30 minutes.'))), [cancel]);
  expect(rows.filter(({ mode }) => mode === 'agent').map(({ pass, searched }) => [pass, searched])).toEqual([[false, false], [false, false], [false, false]]);
  expect(stats(rows, 'agent')).toMatchObject({ 'Answerable, no search run': '3/3' });
  expect(report(rows, { modelId: 'claude-sonnet-5-6', asked: 1 })).toContain('Failed: no search run; no expected page cited');
});

it('fails a wrong page, a citation outside the results, a cut-off answer and an invented answer', async () => {
  const outcomes: [Question, (params: ModelParams) => Message, string][] = [
    [cancel, (params) => answer('30 minutes.', sourceIndex(params, 'cancel.md · § Errors')), 'no expected page cited'],
    [cancel, () => answer('30 minutes.', 99), '1 citations failed the check; no expected page cited'],
    [cancel, (params) => answer('30 min', sourceIndex(params, 'cancel.md · § Cancellation'), 'max_tokens'), 'cut_off'],
    [cancel, () => message([], 'refusal'), 'declined; no expected page cited'],
    [weather, () => answer('Yes, all day.'), 'did not open by saying it is not covered'],
  ];
  for (const [question, reply, reason] of outcomes) {
    const { rows } = await run((params, onText) => (onePass(params) ? Promise.resolve(reply(params)) : good(params, onText)), [question]);
    expect(rows.filter(({ mode, pass }) => mode === 'one-pass' && pass), reason).toEqual([]);
    expect(report(rows, { modelId: 'claude-sonnet-5-6', asked: 1 })).toContain(`Failed: ${reason}\n`);
  }
});

it('joins one-pass text as the app does and calls an empty answer an error', async () => {
  const joined = await run((params, onText) => (onePass(params) ? Promise.resolve(message([{ type: 'text', text: 'Yes, all day.', citations: null }, cited('The documents do not say more.', 0)], 'end_turn')) : good(params, onText)), [weather]);
  const row = joined.rows.find(({ mode }) => mode === 'one-pass')!;
  expect(row).toMatchObject({ answer: 'Yes, all day. The documents do not say more.', pass: false });
  expect(row.segments).toEqual([
    { text: 'Yes, all day.', citations: [] },
    { text: ' The documents do not say more.', citations: row.cited },
  ]);
  expect(row.cited).toHaveLength(1);
  const empty = await run((params, onText) => (onePass(params) ? Promise.resolve(message([], 'max_tokens')) : good(params, onText)), [cancel]);
  expect(empty.rows.find(({ mode }) => mode === 'one-pass')).toMatchObject({ status: 'error', error: 'the model wrote no answer', pass: false });
});

it('lists not-covered answers that passed, and leaves failed calls out of the no-search count', async () => {
  const { rows } = await run((params, onText) => (JSON.stringify(params.messages).includes('rain') ? good(params, onText) : Promise.reject(new Error('Overloaded'))));
  expect(stats(rows, 'agent')).toMatchObject({ Errors: '3', 'Answerable, no search run': '0/3' });
  expect(report(rows, { modelId: 'claude-sonnet-5-6', asked: 2 })).toContain('- weather (agent, run 1, 0 citations): The documents do not cover the weather.');
});

it('starts no further answer once the spend reaches the cap, and leaves unfinished questions out of pass^3', async () => {
  const { rows } = await run(good, [cancel, weather], 0.01);
  expect(rows).toHaveLength(3);
  expect(stats(rows, 'agent')).toMatchObject({ 'pass^3, all questions': '0/0' });
  expect(report(rows, { modelId: 'claude-sonnet-5-6', asked: 2 })).toContain('Stopped at the spend cap after 3 of 12 answers.');
});

it('survives one question that always fails and stops when a mode keeps failing', async () => {
  const flaky: ModelCall = (params, onText) => (onePass(params) && JSON.stringify(params.messages).includes('rain') ? Promise.reject(new Error('Overloaded')) : good(params, onText));
  const { rows } = await run(flaky, [weather, cancel]);
  expect(stats(rows, 'one-pass')).toMatchObject({ Errors: '3', 'pass^3, all questions': '1/2' });
  await expect(run(flaky, [weather, { ...weather, id: 'weather-2' }])).rejects.toThrow('one-pass failed 4 answers in a row, last with: Overloaded');
});

it('reads an answer as not found from its first sentence', () => {
  for (const text of [
    "The library doesn't cover PSD3, so I can't say what it changes.",
    'The documents don’t name the countries on the list.',
    "I can't answer that here, because I only answer from a library of documents on cross-border payments.",
    'The library contains no information on PSD3.',
    'I could not find anything about PSD3 in the documents.',
    'None of the documents cover PSD3.',
    'There is nothing in the documents about fees.',
    'The U.S. documents here do not cover that.',
    'The U.S. CFPB documents do not cover that.',
    "The search results don't cover PSD3.",
    'None of the search results mention PSD3.',
    "PSD3 isn't covered by these documents.",
    'The documents (v1.2) do not cover that.',
    '**PSD3**\n\nThe documents do not cover PSD3.',
    '## PSD3\n\nThe documents do not cover PSD3.',
    '**The documents do not cover PSD3**\n\nPSD2 is the closest match.',
    'I can only answer from these documents. They say nothing about PSD3.',
    'I answer only from the documents in this library, so I left the forecast out.',
    'That question is outside what I can answer here: I only answer from a library of documents.',
  ])
    expect(saysNotFound(text), text).toBe(true);
  for (const text of [
    'A sender has 30 minutes to cancel.',
    'Under § 1005.33 the sender has 180 days. The documents do not say more.',
    'A consumer has 60 days to report an error under Regulation E. The documents do not cover domestic debit cards.',
    'Adults should take 600 IU of vitamin D. The documents do not cover this.',
    'Canberra.',
    'I can only answer from the documents: a sender has 30 minutes to cancel.',
    'Yes, all day. The documents do not say more.',
    'Vitamin D by age:\n\n- Adults: 600 IU\n\nThe documents do not cover this.',
    '| Age | Dose |\n|---|---|\n| Adults | 600 IU |\n\nThe documents do not cover this.',
    '**30 minutes.**\n\nThe documents do not say more.',
    'Yes, all day.\n\n| Day | Rain |\n|---|---|\n| Friday | not in the documents |',
    '',
  ])
    expect(saysNotFound(text), text).toBe(false);
});

it('samples passing answers from the whole run', () => {
  expect(sample([1, 2, 3], 8)).toEqual([1, 2, 3]);
  expect(sample(Array.from({ length: 100 }, (_, i) => i), 4)).toEqual([0, 25, 50, 75]);
});
