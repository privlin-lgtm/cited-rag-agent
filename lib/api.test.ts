import type { Message, StopReason } from '@anthropic-ai/sdk/resources/messages';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { ModelCall, ModelParams } from './agent/loop';
import { setup, type Fixture } from './agent/test-setup';
import { handleAsk, handleCleanup, handleDelete, handleDocuments, handleUpload, type ApiDeps } from './api';
import type { Embedder } from './embed';
import { fakeEmbedder } from './fake-embedder';
import { addCost, addEmbedTokens, clientKey, EMBED_TOKENS_PER_DAY, RESERVE_MICRO_USD, reserveQuestion, reserveUpload } from './limits';
import type { ExcerptsOnly } from './run-state';
import { makePdf } from './test-pdf';
import { ingestUpload } from './upload';

const NOW = new Date('2026-10-07T14:30:00Z');
const IP = '203.0.113.9';
let fixture: Fixture;
let modelCalls: ModelParams[];
let script: (calls: ModelParams[]) => Message | Error;
let gate: Promise<void>;
let info: MockInstance<Console['info']>;
let errorLog: MockInstance<Console['error']>;

const usage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: null, cache_read_input_tokens: null };
const reply = (content: unknown[], stopReason: StopReason) =>
  ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content, stop_reason: stopReason, stop_sequence: null, stop_details: null, usage }) as unknown as Message;
const costing = (usd: number, message: Message): Message => ({ ...message, usage: { ...message.usage, input_tokens: (usd * 1e6) / 2, output_tokens: 0 } });
const text = (value: string, citations: unknown[] | null = null) => ({ type: 'text', text: value, citations });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input, caller: { type: 'direct' } });
const cite = (index: number, start: number) => ({
  type: 'search_result_location',
  search_result_index: index,
  start_block_index: start,
  end_block_index: start + 1,
  cited_text: 'ignored',
  source: 'chunk:0',
  title: null,
});

const model: ModelCall = async (params, onText) => {
  modelCalls.push(structuredClone(params));
  await gate;
  const next = script(modelCalls);
  if (next instanceof Error) throw next;
  for (const block of next.content) if (block.type === 'text') onText(block.text);
  return next;
};

const deps = (overrides: Partial<ApiDeps> = {}, session: string | null = 'sess1'): ApiDeps => ({
  db: fixture.db,
  now: () => NOW,
  sessionId: (async ({ create }: { create: boolean }) => session ?? (create ? 'sess1' : undefined)) as ApiDeps['sessionId'],
  ipSecret: 'ip-secret',
  cronSecret: 'cron-secret',
  budgetUsd: 1,
  model: { id: 'claude-sonnet-5-6', call: model },
  queryEmbedder: fakeEmbedder,
  documentEmbedder: fakeEmbedder,
  ...overrides,
});

const askRequest = (body: unknown, address = IP, headers: Record<string, string> = {}) =>
  new Request('http://test/api/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': address, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

type Line = { type: string; results?: unknown; costUsd: number; latencyMs: number; hits: { file: string }[] };
const events = async (response: Response) =>
  (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Line);

const uploadRequest = (name: string, data: Uint8Array | string, field = 'file', headers: Record<string, string> = {}) => {
  const form = new FormData();
  form.set(field, new File([data as BlobPart], name));
  return new Request('http://test/api/upload', { method: 'POST', headers: { 'x-forwarded-for': IP, ...headers }, body: form });
};

const deleteRequest = (headers: Record<string, string> = {}) => new Request('http://test/api/documents/id', { method: 'DELETE', headers });

const spent = async (bucket: string) => (await fixture.db.query<{ count: number }>('select count::float8 as count from usage_windows where bucket = $1', [bucket]))[0]?.count ?? 0;

beforeEach(async () => {
  fixture = await setup();
  modelCalls = [];
  gate = Promise.resolve();
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
  script = () => reply([text('Nothing to cite.')], 'end_turn');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /api/ask', () => {
  it.each([
    ['an empty question', { question: '' }],
    ['a blank question', { question: '   ' }],
    ['a question over 500 characters', { question: 'x'.repeat(501) }],
    ['a question that is not text', { question: 5 }],
    ['an empty document list', { question: 'ok', documentIds: [] }],
    ['a body that is not JSON', 'not json'],
  ])('answers %s with 400, calls no model and reserves nothing', async (_name, body) => {
    const response = await handleAsk(askRequest(body), deps());
    expect(response.status).toBe(400);
    expect(modelCalls).toHaveLength(0);
    expect(await fixture.db.query('select bucket from usage_windows')).toEqual([]);
  });

  it('streams step, answer, citations and done events, and records cost and embedding tokens', async () => {
    script = (calls) =>
      calls.length === 1
        ? reply([text('Looking.'), toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use')
        : reply([text('Cancel within 30 minutes.', [cite(0, 0)])], 'end_turn');
    const response = await handleAsk(askRequest({ question: 'How long to cancel?' }), deps());
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = await events(response);
    expect(lines.map(({ type }) => type)).toEqual(['answer', 'step', 'answer', 'citations', 'done']);
    expect(lines[1]).toMatchObject({ round: 1, tool: 'search_documents', reason: 'Looking.' });
    expect(lines[3].results).toMatchObject([{ ok: true }]);
    expect(lines[4]).toMatchObject({ model: 'claude-sonnet-5-6', inputTokens: 200, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(lines[4].costUsd).toBeCloseTo(0.0008, 8);
    expect(lines[4].latencyMs).toBeGreaterThanOrEqual(0);
    expect(await spent('anthropic:usd')).toBe(800);
    expect(await spent('embed:tokens')).toBeGreaterThan(0);
  });

  it('writes an error and done event when the model fails, and still charges the calls that returned', async () => {
    script = (calls) => (calls.length === 1 ? reply([toolUse('t1', 'list_documents', {})], 'tool_use') : new Error('Overloaded'));
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines.map(({ type }) => type)).toEqual(['step', 'error', 'done']);
    expect(lines[1]).toMatchObject({ message: 'Claude is busy right now. Please try again in a minute.' });
    expect(errorLog).toHaveBeenCalledOnce();
    expect(JSON.parse(String(errorLog.mock.calls[0][0]))).toEqual({ event: 'ask_error', message: 'Overloaded' });
    expect(await spent('anthropic:usd')).toBe(400);
  });

  it('still ends the stream with a done line and closes it when releasing the hold fails, and logs the failure', async () => {
    const db: ApiDeps['db'] = {
      ...fixture.db,
      query: (text, params) => (params?.[0] === 'anthropic:usd' && params[2] === -RESERVE_MICRO_USD ? Promise.reject(new Error('Neon blip')) : fixture.db.query(text, params)),
    };
    script = () => reply([text('Cancel within 30 minutes.')], 'end_turn');
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps({ db })));
    expect(lines.map(({ type }) => type)).toEqual(['answer', 'citations', 'done']);
    expect(info).toHaveBeenCalledOnce();
    expect(errorLog.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([{ event: 'release_failed', message: 'Error: Neon blip' }]);
    expect(await spent('anthropic:usd')).toBe(RESERVE_MICRO_USD + 400);
  });

  it('shows a plain spending sentence, not the SDK JSON, when the workspace usage limit is reached, and logs the raw text', async () => {
    const raw =
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified workspace API usage limits. You will regain access on 2026-11-01 at 00:00 UTC."},"request_id":"req_011CZ"}';
    script = () => new Error(raw);
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines.map(({ type }) => type)).toEqual(['error', 'done']);
    expect(lines[0]).toMatchObject({ message: 'The demo has reached its spending limit for now. Please try again later.' });
    expect((lines[0] as unknown as { message: string }).message).not.toContain('{');
    expect(errorLog).toHaveBeenCalledOnce();
    expect(JSON.parse(String(errorLog.mock.calls[0][0]))).toEqual({ event: 'ask_error', message: raw });
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status: 'error' });
    expect(await spent('anthropic:usd')).toBe(0);
  });

  it.each([
    ['529 {"type":"error","error":{"type":"overloaded_error"}}', 'Claude is busy right now. Please try again in a minute.'],
    ['429 {"type":"error","error":{"type":"rate_limit_error"}}', 'Claude is busy right now. Please try again in a minute.'],
    ['fetch failed', 'Something went wrong while writing the answer. Please try again.'],
  ])('sends a visitor sentence for the model error %s', async (raw, sentence) => {
    script = () => new Error(raw);
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines[0]).toMatchObject({ type: 'error', message: sentence });
    expect(errorLog).toHaveBeenCalledOnce();
  });

  it('refuses the 16th question in an hour with a 429 and its reset time, before any model call', async () => {
    const key = clientKey(new Headers({ 'x-forwarded-for': IP }), 'ip-secret');
    for (let i = 0; i < 15; i++) await reserveQuestion(fixture.db, key, NOW);
    const response = await handleAsk(askRequest({ question: 'One more?' }), deps());
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('1800');
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('15 questions an hour from each visitor'), resetsAt: '2026-10-07T15:00:00.000Z' });
    expect(modelCalls).toHaveLength(0);
  });

  const spentBudget = { error: expect.stringContaining('question budget for today is used up'), resetsAt: '2026-10-08T00:00:00.000Z' };

  it("answers with the three closest passages, word for word and marked as excerpts, once today's budget is spent, with one debited search and no model call", async () => {
    await addCost(fixture.db, 1, NOW);
    const embedder = vi.fn(fakeEmbedder);
    const question = 'How many minutes to cancel a remittance transfer?';
    const response = await handleAsk(askRequest({ question }), deps({ queryEmbedder: embedder }));
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('34200');
    const body = await response.json();
    expect(body).toMatchObject(spentBudget);
    const { step, excerpts } = body as ExcerptsOnly;
    expect(step).toMatchObject({ type: 'step', tool: 'search_documents', input: { query: question, k: 3 } });
    expect(step.hits).toHaveLength(3);
    expect(excerpts.map(({ n }) => n)).toEqual([1, 2, 3]);
    expect(excerpts[0]).toMatchObject({ file: 'cancel.md', documentId: fixture.ids['cancel.md'] });
    expect(excerpts[0].blocks).toContainEqual({ text: 'The provider must refund the full amount.', cited: false });
    expect(modelCalls).toHaveLength(0);
    expect(embedder).toHaveBeenCalledOnce();
    expect(await spent('embed:tokens')).toBe(Math.ceil(question.length / 4));
    expect(await spent('anthropic:usd')).toBe(1_000_000);
    expect(info).toHaveBeenCalledOnce();
    expect(JSON.parse(String(info.mock.calls[0][0]))).toEqual({ event: 'ask', status: 'excerpts', keywordFallbacks: 0, costUsd: 0, latencyMs: expect.any(Number) });
  });

  it('takes the excerpts only from the selected documents once the budget is spent', async () => {
    await addCost(fixture.db, 1, NOW);
    const { excerpts }: ExcerptsOnly = await (await handleAsk(askRequest({ question: 'cancel a remittance transfer', documentIds: [fixture.ids['settlement.md']] }), deps())).json();
    expect(new Set(excerpts.map(({ file }) => file))).toEqual(new Set(['settlement.md']));
  });

  it('refuses with the question budget message, and searches nothing, once the embedding allowance is spent too', async () => {
    await addCost(fixture.db, 1, NOW);
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY, NOW);
    const embedder = vi.fn(fakeEmbedder);
    const response = await handleAsk(askRequest({ question: 'Anything?' }), deps({ queryEmbedder: embedder }));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(spentBudget);
    expect(embedder).not.toHaveBeenCalled();
    expect(modelCalls).toHaveLength(0);
    expect(await spent('embed:tokens')).toBe(EMBED_TOKENS_PER_DAY);
  });

  it('counts excerpts-only answers against the 15 questions an hour', async () => {
    await addCost(fixture.db, 1, NOW);
    const embedder = vi.fn(fakeEmbedder);
    const key = clientKey(new Headers({ 'x-forwarded-for': IP }), 'ip-secret');
    for (let i = 0; i < 14; i++) await reserveQuestion(fixture.db, key, NOW);
    const ask = () => handleAsk(askRequest({ question: 'Anything?' }), deps({ queryEmbedder: embedder }));
    expect((await (await ask()).json()).excerpts).toHaveLength(3);
    expect(await (await ask()).json()).toEqual({ error: expect.stringContaining('15 questions an hour'), resetsAt: '2026-10-07T15:00:00.000Z' });
    expect(embedder).toHaveBeenCalledOnce();
  });

  it('uses keyword search for the excerpts, and says so in the step and the log, when Voyage fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await addCost(fixture.db, 1, NOW);
    const response = await handleAsk(askRequest({ question: 'cancel a remittance transfer' }), deps({ queryEmbedder: () => Promise.reject(new Error('Voyage is down')) }));
    expect(await response.json()).toMatchObject({ step: { fallback: 'keyword', fallbackReason: 'Voyage is down' }, excerpts: expect.arrayContaining([expect.objectContaining({ file: 'cancel.md' })]) });
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ status: 'excerpts', keywordFallbacks: 1 });
  });

  it('calls no model for a question with $0.76 spent, and leaves the window at $0.76', async () => {
    await addCost(fixture.db, 0.76, NOW);
    const response = await handleAsk(askRequest({ question: 'Anything?' }), deps());
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject(spentBudget);
    expect(modelCalls).toHaveLength(0);
    expect(await spent('anthropic:usd')).toBe(760_000);
  });

  it('starts exactly one of ten simultaneous questions from ten addresses when $0.70 is spent, and gives the other nine excerpts', async () => {
    await addCost(fixture.db, 0.7, NOW);
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    const responses = await Promise.all(Array.from({ length: 10 }, (_, i) => handleAsk(askRequest({ question: 'How long to cancel?' }, `203.0.113.${i + 10}`), deps())));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 429, 429, 429, 429, 429, 429, 429, 429, 429]);
    expect(await spent('anthropic:usd')).toBe(950_000);
    open();
    await events(responses.find(({ status }) => status === 200) as Response);
    for (const refused of responses.filter(({ status }) => status === 429)) expect((await refused.json()).excerpts).toHaveLength(3);
    expect(modelCalls).toHaveLength(1);
    expect(await spent('anthropic:usd')).toBe(700_000 + 400);
  });

  it.each([
    ['a completed run', () => reply([text('Done.')], 'end_turn'), 400],
    ['a cut-off run', () => reply([text('Partial')], 'max_tokens'), 400],
    ['a run Claude declined', () => reply([], 'refusal'), 400],
    ['a model error', () => new Error('Overloaded'), 0],
    ['a thrown error', () => reply([text('?')], 'stop_sequence'), 400],
  ])('leaves exactly the actual cost in the window after %s', async (_name, next, cost) => {
    script = next;
    await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(await spent('anthropic:usd')).toBe(cost);
  });

  it('leaves exactly the actual cost in the window when the client disconnects mid-run', async () => {
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    const response = await handleAsk(askRequest({ question: 'How long to cancel?' }), deps());
    expect(await spent('anthropic:usd')).toBe(RESERVE_MICRO_USD);
    await response.body?.cancel();
    open();
    await vi.waitFor(async () => expect(await spent('anthropic:usd')).toBe(400));
    expect(modelCalls).toHaveLength(1);
  });

  it('makes no second model call when the visitor leaves during the first tool round, keeps that call\'s cost and logs abandoned', async () => {
    const leaving: Embedder = async (texts, inputType, onBatch) => {
      await reader.cancel();
      return fakeEmbedder(texts, inputType, onBatch);
    };
    script = (calls) =>
      calls.length === 1
        ? reply([text('Looking.'), toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use')
        : reply([text('Cancel within 30 minutes.', [cite(0, 0)])], 'end_turn');
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    const response = await handleAsk(askRequest({ question: 'How long to cancel?' }), deps({ queryEmbedder: leaving }));
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    open();
    await vi.waitFor(() => expect(info).toHaveBeenCalledOnce());
    expect(modelCalls).toHaveLength(1);
    await vi.waitFor(async () => expect(await spent('anthropic:usd')).toBe(400));
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status: 'abandoned', rounds: 1, toolCalls: 1 });
  });

  it('makes no second model call when only the request signal aborts during the first tool round, keeps that call\'s cost, logs abandoned and releases the hold', async () => {
    const visitor = new AbortController();
    const leaving: Embedder = async (texts, inputType, onBatch) => {
      visitor.abort();
      return fakeEmbedder(texts, inputType, onBatch);
    };
    script = (calls) =>
      calls.length === 1
        ? reply([text('Looking.'), toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use')
        : reply([text('Cancel within 30 minutes.', [cite(0, 0)])], 'end_turn');
    const request = new Request(askRequest({ question: 'How long to cancel?' }), { signal: visitor.signal });
    await handleAsk(request, deps({ queryEmbedder: leaving }));
    await vi.waitFor(() => expect(info).toHaveBeenCalledOnce());
    expect(modelCalls).toHaveLength(1);
    await vi.waitFor(async () => expect(await spent('anthropic:usd')).toBe(400));
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status: 'abandoned', rounds: 1, toolCalls: 1 });
  });

  it('ends a tool_use stop with no tool block in an explicit error, logs error and releases the hold', async () => {
    script = () => reply([text('Let me look that up.')], 'tool_use');
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines.map(({ type }) => type)).toEqual(['answer', 'error', 'done']);
    expect(lines[1]).toMatchObject({ message: 'Something went wrong while writing the answer. Please try again.' });
    expect(errorLog).toHaveBeenCalledOnce();
    expect(JSON.parse(String(errorLog.mock.calls[0][0]))).toEqual({ event: 'ask_error', message: 'the model stopped for a tool call but sent no tool_use block' });
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status: 'error' });
    expect(await spent('anthropic:usd')).toBe(400);
  });

  it.each([
    ['an answer that reaches max_tokens', () => reply([text('A sender can')], 'max_tokens'), 'cut_off'],
    ['a failed model call', () => new Error('Overloaded'), 'error'],
  ])('logs that the spending stop refused a search when the run then ends in %s', async (_, last, status) => {
    script = (calls) => (calls.length === 1 ? costing(RESERVE_MICRO_USD / 1e6, reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use')) : last());
    await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status, stopped: 'spending' });
  });

  it('stops searching once the run has spent its hold, sends the answer as cut off, and leaves the actual cost in the window', async () => {
    script = (calls) =>
      calls.length === 1
        ? costing(RESERVE_MICRO_USD / 1e6, reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use'))
        : reply([text('I could not finish searching.')], 'end_turn');
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines.map(({ type }) => type)).toEqual(['step', 'answer', 'citations', 'done']);
    expect(lines[0]).toMatchObject({ hits: [], error: expect.stringContaining('reached its spending limit') });
    expect(lines[2]).toMatchObject({ status: 'cut_off', stopped: 'spending' });
    expect(JSON.parse(String(info.mock.calls[0][0]))).toMatchObject({ event: 'ask', status: 'cut_off', stopped: 'spending' });
    expect(await spent('anthropic:usd')).toBe(RESERVE_MICRO_USD + 400);
    expect(await spent('embed:tokens')).toBe(0);
  });

  it("answers 400 for a document id outside the session, another session's upload included, and reserves no budget", async () => {
    const other = await ingestUpload(fixture.db, fakeEmbedder, 'sess2', 'theirs.txt', new TextEncoder().encode('Private notes.'));
    for (const documentIds of [[other.id], ['00000000-0000-0000-0000-000000000000'], [fixture.ids['cancel.md'], other.id]]) {
      const response = await handleAsk(askRequest({ question: 'Hello?', documentIds }), deps());
      expect(response.status).toBe(400);
    }
    expect(modelCalls).toHaveLength(0);
    expect(await spent('anthropic:usd')).toBe(0);
  });

  it('searches only the selected documents', async () => {
    script = (calls) => (calls.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'remittance transfer', k: 10 })], 'tool_use') : reply([text('Done.')], 'end_turn'));
    const lines = await events(await handleAsk(askRequest({ question: 'Hello?', documentIds: [fixture.ids['settlement.md']] }), deps()));
    const step = lines.find(({ type }) => type === 'step');
    expect(new Set(step?.hits.map(({ file }) => file))).toEqual(new Set(['settlement.md']));
  });

  it("keeps another session's upload out of the scope", async () => {
    const other = await ingestUpload(fixture.db, fakeEmbedder, 'sess2', 'theirs.txt', new TextEncoder().encode('Private notes about refunds.'));
    script = (calls) => (calls.length === 1 ? reply([toolUse('t1', 'list_documents', {})], 'tool_use') : reply([text('Done.')], 'end_turn'));
    await events(await handleAsk(askRequest({ question: 'What is there?' }), deps()));
    const listing = JSON.stringify(modelCalls[1].messages);
    expect(listing).toContain(fixture.ids['cancel.md']);
    expect(listing).not.toContain(other.id);
  });

  it('debits the query embedding tokens that came back even when the search then falls back to keywords', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing: Embedder = async (_texts, _inputType, onBatch) => {
      await onBatch?.(7);
      throw new Error('Voyage failed after billing');
    };
    script = (calls) =>
      calls.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer' })], 'tool_use') : reply([text('Done.')], 'end_turn');
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps({ queryEmbedder: failing })));
    expect(lines.find(({ type }) => type === 'step')).toMatchObject({ fallback: 'keyword' });
    expect(await spent('embed:tokens')).toBe(7);
  });

  it('uses the keyword fallback for every search once the embedding budget is spent, and logs why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY, NOW);
    script = (calls) =>
      calls.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer' })], 'tool_use') : reply([text('Done.')], 'end_turn');
    const lines = await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(lines.find(({ type }) => type === 'step')).toMatchObject({ fallback: 'keyword', fallbackReason: expect.stringContaining('budget for reading uploads is used up') });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('search_documents fell back to keyword search: The demo\'s budget for reading uploads is used up'));
  });
});

describe('POST /api/upload', () => {
  it('stores a text file for the session and records the embedding tokens', async () => {
    const response = await handleUpload(uploadRequest('notes.md', '# Refunds\nRefunds arrive within 12 days.'), deps());
    expect(response.status).toBe(200);
    expect((await response.json()).document).toMatchObject({ filename: 'notes.md', origin: 'upload', kind: 'md', chunks: 1 });
    expect(await spent('embed:tokens')).toBeGreaterThan(0);
  });

  it('replaces an earlier upload of the same filename in the same session', async () => {
    await handleUpload(uploadRequest('notes.md', '# Refunds\nRefunds arrive within 12 days.'), deps());
    await handleUpload(uploadRequest('notes.md', '# Refunds\nRefunds arrive within 30 days.'), deps());
    const { documents } = await (await handleDocuments(deps())).json();
    expect(documents.filter(({ origin }: { origin: string }) => origin === 'upload')).toHaveLength(1);
    expect(await fixture.db.query("select content from chunks c join documents d on d.id = c.document_id where d.collection = 'upload:sess1'")).toEqual([
      { content: '# Refunds\nRefunds arrive within 30 days.' },
    ]);
  });

  it('refuses a text file of about 500 KB with a 413 that names the cap, before Voyage is called', async () => {
    const embedder = vi.fn(fakeEmbedder);
    const response = await handleUpload(uploadRequest('big.txt', 'Refunds arrive within twelve days.\n\n'.repeat(14_000)), deps({ documentEmbedder: embedder }));
    expect(response.status).toBe(413);
    expect((await response.json()).error).toMatch(/about 1\d\d,\d{3} tokens.*the limit is 100,000 tokens/);
    expect(embedder).not.toHaveBeenCalled();
    expect(await spent('embed:tokens')).toBe(0);
    expect(await fixture.db.query("select 1 from documents where collection like 'upload:%'")).toEqual([]);
  });

  it('refuses an upload whose estimate would pass the daily embedding budget, with the reset time, before Voyage is called', async () => {
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY - 20, NOW);
    const embedder = vi.fn(fakeEmbedder);
    const response = await handleUpload(uploadRequest('notes.md', `# A\n${'Refunds arrive within twelve days of the request. '.repeat(4)}`), deps({ documentEmbedder: embedder }));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('This file needs more of today'), resetsAt: '2026-10-08T00:00:00.000Z' });
    expect(embedder).not.toHaveBeenCalled();
    expect(await spent('embed:tokens')).toBe(EMBED_TOKENS_PER_DAY - 20);
  });

  it('has already debited the batch that came back when the ingest fails afterwards', async () => {
    const failing: Embedder = async (_texts, _inputType, onBatch) => {
      await onBatch?.(120);
      throw new Error('Voyage failed on the second batch');
    };
    await expect(handleUpload(uploadRequest('notes.md', '# A\nText.'), deps({ documentEmbedder: failing }))).rejects.toThrow('Voyage failed on the second batch');
    expect(await spent('embed:tokens')).toBe(120);
  });

  it('refuses the 11th upload in a day with a 429', async () => {
    const key = clientKey(new Headers({ 'x-forwarded-for': IP }), 'ip-secret');
    for (let i = 0; i < 10; i++) await reserveUpload(fixture.db, key, NOW);
    const response = await handleUpload(uploadRequest('notes.md', '# A\nText.'), deps());
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('10 uploads a day from each visitor'), resetsAt: '2026-10-08T00:00:00.000Z' });
  });

  it('refuses uploads, with the reset time, once the embedding budget is spent', async () => {
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY, NOW);
    const response = await handleUpload(uploadRequest('notes.md', '# A\nText.'), deps());
    expect(response.status).toBe(429);
    expect((await response.json()).error).toContain('budget for reading uploads is used up');
  });

  const edited = (from: string, to: string) => new TextEncoder().encode(new TextDecoder().decode(makePdf([['Refunds arrive within 12 days.'], ['Fees are on page two.']])).replace(from, to));

  it.each([
    ['cut off halfway', makePdf([['Refunds arrive within 12 days.']]).slice(0, 300), 'damaged'],
    ['not a PDF inside', new TextEncoder().encode('Just text.'), 'damaged'],
    ['missing a page', edited('6 0 R', '99 0 R'), 'damaged'],
    ['password-protected', edited('/Root 1 0 R', `/Root 1 0 R /ID [<00> <00>] /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -44 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`), 'protected by a password'],
    ['encrypted with an odd key length', edited('/Root 1 0 R', '/Root 1 0 R /ID [<00> <00>] /Encrypt << /Filter /Standard /V 2 /R 3 /Length 13 >>'), 'encryption'],
    ['encrypted in a way pdf.js does not know', edited('/Root 1 0 R', '/Root 1 0 R /Encrypt << /Filter /Foo /V 2 /R 3 >>'), 'encryption'],
  ])('answers a PDF that is %s with a 422 that says why, embeds nothing and keeps the earlier upload of that name', async (_name, data, reason) => {
    const earlier = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'terms.pdf', makePdf([['Refunds arrive within 30 days.']]));
    const embedder = vi.fn(fakeEmbedder);
    const response = await handleUpload(uploadRequest('terms.pdf', data), deps({ documentEmbedder: embedder }));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toContain(reason);
    expect(embedder).not.toHaveBeenCalled();
    expect(await fixture.db.query("select d.id::text as id, c.content from documents d join chunks c on c.document_id = d.id where d.collection like 'upload:%'")).toEqual([
      { id: earlier.id, content: 'Refunds arrive within 30 days.' },
    ]);
  });

  it.each([
    ['only blank space', 'notes.txt', ' \n\t\n'],
    ['only NUL characters', 'notes.txt', '\0\0\0'],
    ['only front matter', 'notes.md', '---\ntitle: Refunds\n---\n'],
    ['only an image', 'notes.md', '![Refund chart](chart.png)\n'],
  ])('answers a text file that holds %s with a 422, embeds nothing and keeps the earlier upload of that name', async (_name, filename, content) => {
    const earlier = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', filename, new TextEncoder().encode('Refunds arrive within 30 days.'));
    const embedder = vi.fn(fakeEmbedder);
    const response = await handleUpload(uploadRequest(filename, content), deps({ documentEmbedder: embedder }));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'The file has no text to search.' });
    expect(embedder).not.toHaveBeenCalled();
    expect(await fixture.db.query("select id::text as id from documents where collection like 'upload:%'")).toEqual([{ id: earlier.id }]);
  });

  it('rejects a missing file, a wrong type, an empty file, a file over 4 MB, a scanned PDF and a PDF over 40 pages', async () => {
    expect((await handleUpload(uploadRequest('notes.md', 'x', 'other'), deps())).status).toBe(400);
    expect((await handleUpload(uploadRequest('malware.exe', 'x'), deps())).status).toBe(400);
    expect((await handleUpload(uploadRequest('empty.txt', ''), deps())).status).toBe(400);
    expect((await handleUpload(uploadRequest('big.txt', new Uint8Array(4 * 1024 * 1024 + 1)), deps())).status).toBe(413);
    const scanned = await handleUpload(uploadRequest('scan.pdf', makePdf([[], []])), deps());
    expect(scanned.status).toBe(422);
    expect((await scanned.json()).error).toContain('OCR is out of scope');
    const pages = Array.from({ length: 41 }, (_, i) => [`Topic ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))} text.`]);
    expect((await handleUpload(uploadRequest('long.pdf', makePdf(pages)), deps())).status).toBe(413);
    expect(await spent('embed:tokens')).toBe(0);
  });

  it('refuses a body that announces more than the limit without reading it', async () => {
    const request = { headers: new Headers({ 'content-length': '9999999' }), formData: async () => Promise.reject(new Error('should not be read')) } as unknown as Request;
    expect((await handleUpload(request, deps())).status).toBe(413);
  });
});

describe('GET /api/documents and DELETE /api/documents/:id', () => {
  it("lists the corpus and this session's uploads only", async () => {
    await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'mine.txt', new TextEncoder().encode('Mine.'));
    await ingestUpload(fixture.db, fakeEmbedder, 'sess2', 'theirs.txt', new TextEncoder().encode('Theirs.'));
    const { documents } = await (await handleDocuments(deps())).json();
    expect(documents.map(({ filename }: { filename: string }) => filename).sort()).toEqual(['cancel.md', 'mine.txt', 'rule.txt', 'sca.md', 'settlement.md']);
    const { documents: anonymous } = await (await handleDocuments(deps({}, null))).json();
    expect(anonymous.some(({ origin }: { origin: string }) => origin === 'upload')).toBe(false);
  });

  it("deletes the session's own upload, and nothing else", async () => {
    const mine = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'mine.txt', new TextEncoder().encode('Mine.'));
    const theirs = await ingestUpload(fixture.db, fakeEmbedder, 'sess2', 'theirs.txt', new TextEncoder().encode('Theirs.'));
    expect((await handleDelete(deleteRequest(), theirs.id, deps())).status).toBe(404);
    expect((await handleDelete(deleteRequest(), fixture.ids['cancel.md'], deps())).status).toBe(404);
    expect((await handleDelete(deleteRequest(), 'not-a-uuid', deps())).status).toBe(400);
    expect((await handleDelete(deleteRequest(), mine.id, deps())).status).toBe(204);
    expect((await handleDelete(deleteRequest(), mine.id, deps())).status).toBe(404);
    expect(await fixture.db.query('select count(*)::int as n from documents')).toEqual([{ n: 5 }]);
  });

  it('answers 404 when the request has no session', async () => {
    const mine = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'mine.txt', new TextEncoder().encode('Mine.'));
    expect((await handleDelete(deleteRequest(), mine.id, deps({}, null))).status).toBe(404);
  });
});

describe('the server log line', () => {
  const logged = () => info.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

  it('writes exactly one JSON line per completed run, with counts, tokens, cost and latency, and nothing from the request', async () => {
    script = (calls) =>
      calls.length === 1
        ? reply([text('Looking.'), toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })], 'tool_use')
        : reply([text('Cancel within 30 minutes.', [cite(0, 0)])], 'end_turn');
    await events(await handleAsk(askRequest({ question: 'How long does the zebra wait?', documentIds: [fixture.ids['cancel.md']] }), deps()));
    expect(info).toHaveBeenCalledOnce();
    expect(logged()[0]).toEqual({
      event: 'ask',
      status: 'complete',
      rounds: 1,
      toolCalls: 1,
      keywordFallbacks: 0,
      model: 'claude-sonnet-5-6',
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: expect.closeTo(0.0008, 8),
      latencyMs: expect.any(Number),
    });
    const raw = String(info.mock.calls[0][0]);
    for (const hidden of ['zebra', 'sess1', fixture.ids['cancel.md'], clientKey(new Headers({ 'x-forwarded-for': IP }), 'ip-secret'), IP]) expect(raw).not.toContain(hidden);
  });

  it.each([
    ['cut_off', () => reply([text('Partial')], 'max_tokens')],
    ['declined', () => reply([], 'refusal')],
    ['error', () => new Error('Overloaded')],
    ['error', () => reply([text('?')], 'stop_sequence')],
  ])('writes one line with status %s', async (status, next) => {
    script = next;
    await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(info).toHaveBeenCalledOnce();
    expect(logged()[0]).toMatchObject({ event: 'ask', status });
  });

  it('counts the keyword fallbacks and every tool call', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY, NOW);
    script = (calls) =>
      calls.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer' }), toolUse('t2', 'list_documents', {})], 'tool_use')
        : reply([text('Done.')], 'end_turn');
    await events(await handleAsk(askRequest({ question: 'How long to cancel?' }), deps()));
    expect(logged()[0]).toMatchObject({ status: 'complete', rounds: 1, toolCalls: 2, keywordFallbacks: 1 });
  });

  it('writes nothing for a question that was refused before a run', async () => {
    await handleAsk(askRequest('not json'), deps());
    await handleAsk(askRequest({ question: 'Hi?' }, IP, { 'sec-fetch-site': 'cross-site' }), deps());
    await addCost(fixture.db, 1, NOW);
    await addEmbedTokens(fixture.db, EMBED_TOKENS_PER_DAY, NOW);
    expect((await handleAsk(askRequest({ question: 'Hi?' }), deps())).status).toBe(429);
    expect(info).not.toHaveBeenCalled();
  });
});

describe('the cross-site write guard', () => {
  const foreign: Record<string, string>[] = [
    { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' },
    { origin: 'https://example.com' },
    { origin: 'http://test:3000' },
    { origin: 'null' },
    { 'sec-fetch-site': 'same-origin', origin: 'https://example.com' },
  ];
  const own: Record<string, string>[] = [{},{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, { origin: 'http://test' }, { 'sec-fetch-site': 'same-origin', origin: 'http://test' }];
  const nothingReserved = async () => expect(await fixture.db.query('select bucket from usage_windows')).toEqual([]);

  it('answers POST /api/ask with 403 before any reservation, database work or model call, and lets the site itself through', async () => {
    for (const headers of foreign) {
      const response = await handleAsk(askRequest({ question: 'How long to cancel?' }, IP, headers), deps({ sessionId: async () => Promise.reject(new Error('no session work')) }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'Cross-site requests are not allowed.' });
    }
    expect(modelCalls).toHaveLength(0);
    await nothingReserved();
    for (const headers of own) expect((await events(await handleAsk(askRequest({ question: 'How long to cancel?' }, IP, headers), deps()))).at(-1)?.type).toBe('done');
  });

  it('answers POST /api/upload with 403 before any reservation or embedding, and lets the site itself through', async () => {
    const embedder = vi.fn(fakeEmbedder);
    for (const headers of foreign) {
      const response = await handleUpload(uploadRequest('notes.md', '# A\nText.', 'file', headers), deps({ documentEmbedder: embedder, sessionId: async () => Promise.reject(new Error('no session work')) }));
      expect(response.status).toBe(403);
    }
    expect(embedder).not.toHaveBeenCalled();
    await nothingReserved();
    for (const headers of own) expect((await handleUpload(uploadRequest('notes.md', '# A\nText.', 'file', headers), deps())).status).toBe(200);
  });

  it('answers DELETE /api/documents/:id with 403 and keeps the upload, and lets the site itself through', async () => {
    const mine = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'mine.txt', new TextEncoder().encode('Mine.'));
    for (const headers of foreign) expect((await handleDelete(deleteRequest(headers), mine.id, deps({ sessionId: async () => Promise.reject(new Error('no session work')) }))).status).toBe(403);
    expect(await fixture.db.query("select filename from documents where collection like 'upload:%'")).toEqual([{ filename: 'mine.txt' }]);
    for (const headers of own) {
      const again = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'again.txt', new TextEncoder().encode('Mine.'));
      expect((await handleDelete(deleteRequest(headers), again.id, deps())).status).toBe(204);
    }
  });

  it('compares the Origin with the Host header when the request has one', async () => {
    const request = askRequest({ question: 'How long to cancel?' }, IP, { host: 'cited.example', origin: 'https://cited.example' });
    expect((await events(await handleAsk(request, deps()))).at(-1)?.type).toBe('done');
    const other = askRequest({ question: 'How long to cancel?' }, IP, { host: 'cited.example', origin: 'http://test' });
    expect((await handleAsk(other, deps())).status).toBe(403);
  });
});

describe('GET /api/cron/cleanup', () => {
  const cleanup = (authorization?: string) => new Request('http://test/api/cron/cleanup', { headers: authorization ? { authorization } : {} });

  it('refuses a call without the cron secret', async () => {
    for (const authorization of [undefined, 'Bearer wrong', 'Bearer cron-secret-and-more', 'cron-secret']) expect((await handleCleanup(cleanup(authorization), deps())).status).toBe(401);
  });

  it('deletes uploads older than 24 hours and expired windows, and keeps the rest', async () => {
    const old = await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'old.txt', new TextEncoder().encode('Old.'));
    await ingestUpload(fixture.db, fakeEmbedder, 'sess1', 'fresh.txt', new TextEncoder().encode('Fresh.'));
    await fixture.db.query("update documents set created_at = $2::timestamptz - interval '25 hours' where id = $1::uuid", [old.id, NOW.toISOString()]);
    await reserveQuestion(fixture.db, 'abc', new Date('2026-10-07T11:00:00Z'));
    await reserveQuestion(fixture.db, 'abc', NOW);
    const response = await handleCleanup(cleanup('Bearer cron-secret'), deps());
    expect(await response.json()).toEqual({ uploadsDeleted: 1, windowsDeleted: 1 });
    expect(await fixture.db.query("select filename from documents where collection like 'upload:%'")).toEqual([{ filename: 'fresh.txt' }]);
    expect(await fixture.db.query('select count(*)::int as n from usage_windows')).toEqual([{ n: 1 }]);
  });
});
