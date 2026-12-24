import type { Message } from '@anthropic-ai/sdk/resources/messages';
import { beforeAll, expect, it, vi } from 'vitest';
import type { ModelCall } from '../lib/agent/loop';
import { setup, type Fixture } from '../lib/agent/test-setup';
import type { Question } from '../lib/evals';
import { fakeEmbedder } from '../lib/fake-embedder';
import { compare, report, summary, type Row } from './compare-models';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let fixture: Fixture;
let documents: { filename: string; sha256: string }[];

beforeAll(async () => {
  fixture = await setup();
  documents = await fixture.db.query("select filename, sha256 from documents where collection = 'corpus'");
});

const questions: Question[] = [
  { id: 'cancel', question: 'How long to cancel?', expected: [{ filename: 'cancel.md', locator: '§ Cancellation' }] },
  { id: 'weather', question: 'Will it rain?', notCovered: 'out-of-corpus', expected: [] },
];
const usage = { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: null, cache_read_input_tokens: null };
const message = (content: unknown[], stop_reason: string) => ({ role: 'assistant', content, stop_reason, usage }) as unknown as Message;
const cite = { type: 'search_result_location', search_result_index: 0, start_block_index: 0, end_block_index: 1, cited_text: '', source: '', title: null };

const model: ModelCall = async ({ model: id, messages }) => {
  const asked = JSON.stringify(messages[0]);
  if (asked.includes('rain')) {
    if (id === 'claude-sonnet-5-6') throw new Error('Overloaded');
    return message([{ type: 'text', text: 'Not covered.', citations: null }], 'end_turn');
  }
  if (messages.length === 1) return message([{ type: 'tool_use', id: 't1', name: 'search_documents', input: { query: 'cancel a remittance transfer', k: 1 } }], 'tool_use');
  return message([{ type: 'text', text: '30 minutes | in full.', citations: [cite] }], 'end_turn');
};

const run = async (maxUsd: number) => {
  const seen: number[] = [];
  const rows = await compare({ db: fixture.db, embed: fakeEmbedder, model }, { questions, documents, maxUsd, onRow: (soFar) => seen.push(soFar.length) });
  return { rows, seen };
};
const pick = (rows: Row[], id: string, modelId: string) => rows.find((row) => row.id === id && row.model === modelId)!;

it('asks both models every question, swaps who goes first, and scores each answer', async () => {
  const { rows, seen } = await run(1);
  expect(rows.map(({ id, model: name }) => `${id} ${name}`)).toEqual(['cancel claude-sonnet-5-5', 'cancel claude-sonnet-5-6', 'weather claude-sonnet-5-6', 'weather claude-sonnet-5-5']);
  expect(seen).toEqual([1, 2, 3, 4]);
  expect(pick(rows, 'cancel', 'claude-sonnet-5-6')).toMatchObject({ status: 'complete', rightSource: true, citations: 1, passed: 1, steps: 1, blankReasons: 1, keywordFallbacks: 0, inputTokens: 2000, outputTokens: 200 });
  expect(pick(rows, 'cancel', 'claude-sonnet-5-6').costUsd).toBeCloseTo(0.006, 10);
  expect(pick(rows, 'weather', 'claude-sonnet-5-6')).toMatchObject({ status: 'error', error: 'Overloaded', rightSource: null, costUsd: 0 });
  expect(Object.fromEntries(summary(rows.filter((row) => row.model === 'claude-sonnet-5-6')))).toMatchObject({ Questions: '2', 'Right source cited': '1/1', 'Not covered, cited nothing': '0/1', 'Citations passed': '1/1', Errors: '1' });
  const text = report(rows, 'low');
  expect(text).toContain('| Answer | 30 minutes \\| in full. | 30 minutes \\| in full. |');
  expect(text).toContain('## weather (not covered by the documents)');
  expect(text).toContain('error: Overloaded');
});

it('names the source, or the failure, of each citation beside the text it belongs to', async () => {
  const twoCitations: ModelCall = async (params, onText) =>
    params.messages.length === 1
      ? model(params, onText)
      : message([{ type: 'text', text: '30 minutes.', citations: [cite] }, { type: 'text', text: ' In full.', citations: [{ ...cite, search_result_index: 9 }] }, { type: 'text', text: ' Stay safe.', citations: null }], 'end_turn');
  const [row] = await compare({ db: fixture.db, embed: fakeEmbedder, model: twoCitations }, { questions: questions.slice(0, 1), documents, maxUsd: 1, onRow: () => {} });
  expect(row.segments).toEqual([
    { text: '30 minutes.', citations: row.cited },
    { text: ' In full.', citations: ['failed: index'] },
    { text: ' Stay safe.', citations: [] },
  ]);
  expect(row.cited).toHaveLength(1);
});

it('counts the searches that fell back to keywords because the embedding failed', async () => {
  const embed = () => Promise.reject(new Error('Voyage is down'));
  const rows = await compare({ db: fixture.db, embed, model }, { questions: questions.slice(0, 1), documents, maxUsd: 1, onRow: () => {} });
  expect(rows.map(({ keywordFallbacks }) => keywordFallbacks)).toEqual([1, 1]);
  expect(Object.fromEntries(summary(rows))).toMatchObject({ 'Keyword fallbacks': '2', Errors: '0' });
});

it('starts no further question once the spend reaches the cap', async () => {
  const { rows } = await run(0.01);
  expect(rows.map(({ id }) => id)).toEqual(['cancel', 'cancel']);
});

it('stops when one model fails three questions in a row', async () => {
  const weather = questions[1];
  const seen: Row[] = [];
  const failing = compare(
    { db: fixture.db, embed: fakeEmbedder, model },
    { questions: [1, 2, 3, 4, 5].map((n) => ({ ...weather, id: `weather-${n}` })), documents, maxUsd: 1, onRow: (rows) => seen.splice(0, seen.length, ...rows) },
  );
  await expect(failing).rejects.toThrow('claude-sonnet-5-6 failed three questions in a row, last with: Overloaded');
  expect(seen.filter(({ model: id }) => id === 'claude-sonnet-5-6')).toHaveLength(3);
});
