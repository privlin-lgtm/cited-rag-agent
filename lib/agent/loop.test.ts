import Anthropic from '@anthropic-ai/sdk';
import type { Message, SearchResultBlockParam, StopReason, TextCitation, ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Embedder } from '../embed';
import { fakeEmbedder } from '../fake-embedder';
import { RESERVE_MICRO_USD } from '../limits';
import type { PricedModel } from '../pricing';
import { anthropicModel, requestSettings, runAgent, type AgentEvent, type ModelCall, type ModelParams } from './loop';
import { tools } from './tools';
import { setup, type Fixture } from './test-setup';

let fixture: Fixture;

const usage = { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: null, cache_read_input_tokens: null };
const reply = (content: unknown[], stopReason: StopReason | null) =>
  ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content, stop_reason: stopReason, stop_sequence: null, stop_details: null, usage }) as unknown as Message;
const costing = (usd: number, message: Message): Message => ({ ...message, usage: { ...message.usage, input_tokens: (usd * 1e6) / 2, output_tokens: 0 } });
const text = (value: string, citations: TextCitation[] | null = null) => ({ type: 'text', text: value, citations });
const thinking = (value: string) => ({ type: 'thinking', thinking: value, signature: `sig-${value}` });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input, caller: { type: 'direct' } });
const cite = (index: number, start: number, end = start + 1): TextCitation => ({
  type: 'search_result_location',
  search_result_index: index,
  start_block_index: start,
  end_block_index: end,
  cited_text: 'ignored',
  source: 'chunk:0',
  title: null,
});

const scripted = (script: (calls: ModelParams[]) => Message | Error) => {
  const calls: ModelParams[] = [];
  const model: ModelCall = async (params, onText) => {
    calls.push(structuredClone(params));
    const next = script(calls);
    if (next instanceof Error) throw next;
    for (const block of next.content) if (block.type === 'text') onText(block.text);
    return next;
  };
  return { model, calls };
};

const run = async (model: ModelCall, { scope = fixture.all, embed = fakeEmbedder as Embedder, signal = new AbortController().signal, modelId = 'claude-sonnet-5-6' as PricedModel } = {}) => {
  const events: AgentEvent[] = [];
  await runAgent({ model, modelId, db: fixture.db, embed, scope, sourceUrlOf: () => null, signal }, 'How long to cancel?', (event) => events.push(event));
  return events;
};

const ofType = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) => events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

const toolResults = (params: ModelParams) =>
  params.messages.flatMap((message) => (typeof message.content === 'string' ? [] : message.content)).filter((block): block is ToolResultBlockParam => block.type === 'tool_result');

const searchResults = (params: ModelParams) =>
  toolResults(params)
    .flatMap((result) => (Array.isArray(result.content) ? result.content : []))
    .filter((block): block is SearchResultBlockParam => block.type === 'search_result');

const breakpoints = (params: ModelParams) =>
  toolResults(params)
    .flatMap((result) => (Array.isArray(result.content) ? result.content : []))
    .filter((block) => 'cache_control' in block && block.cache_control);

beforeEach(async () => {
  fixture = await setup();
});

describe('runAgent', () => {
  it('sends exactly the four read-only tools on every model call, the last round included', async () => {
    const { model, calls } = scripted((so) => (so.length < 7 ? reply([toolUse(`t${so.length}`, 'list_documents', {})], 'tool_use') : reply([text('Done.')], 'end_turn')));
    await run(model);
    expect(calls.length).toBeGreaterThan(1);
    for (const params of calls) {
      expect(params.tools?.map((tool) => ('name' in tool ? tool.name : null))).toEqual(['search_documents', 'keyword_search', 'read_neighbours', 'list_documents']);
      expect(params.tools).toEqual(tools);
    }
  });

  it('maps citations from either round through one global index and passes assistant turns back unchanged', async () => {
    const first = [text('Looking for cancellation rules.'), toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 3 })];
    const second = [toolUse('t2', 'keyword_search', { terms: '1005.33' })];
    const { model, calls } = scripted((so) => {
      if (so.length === 1) return reply(first, 'tool_use');
      if (so.length === 2) return reply(second, 'tool_use');
      const titles = searchResults(so[2]).map(({ title }) => title);
      const roundOne = searchResults(so[1]).length;
      const cancel = titles.findIndex((title) => title === 'cancel.md · § Cancellation');
      const rule = titles.findIndex((title, i) => i >= roundOne && title.startsWith('rule.txt'));
      return reply([text('Cancel within 30 minutes. Errors follow section 1005.33.', [cite(cancel, 0), cite(rule, 0)])], 'end_turn');
    });
    const events = await run(model);

    expect(calls).toHaveLength(3);
    expect(ofType(events, 'step').map(({ round, tool }) => [round, tool])).toEqual([
      [1, 'search_documents'],
      [2, 'keyword_search'],
    ]);
    expect(ofType(events, 'step')[0].reason).toBe('Looking for cancellation rules.');
    expect(ofType(events, 'step')[1].reason).toBe('');
    expect(events.findIndex((event) => event.type === 'answer')).toBeLessThan(events.findIndex((event) => event.type === 'step'));

    const [citations] = ofType(events, 'citations');
    expect(citations.status).toBe('complete');
    expect(citations.results.map((result) => result.ok)).toEqual([true, true]);
    expect(citations.excerpts.map(({ file }) => file)).toEqual(['cancel.md', 'rule.txt']);
    expect(citations.segments).toEqual([{ text: 'Cancel within 30 minutes. Errors follow section 1005.33.', refs: [0, 1] }]);

    expect(calls[1].messages[1]).toEqual({ role: 'assistant', content: first });
    expect(calls[2].messages[3]).toEqual({ role: 'assistant', content: second });
    const sources = searchResults(calls[2]).map(({ source }) => source);
    expect(sources).toEqual([...searchResults(calls[1]).map(({ source }) => source), ...sources.slice(searchResults(calls[1]).length)]);
    expect(new Set(sources).size).toBeGreaterThan(1);
    expect(breakpoints(calls[1])).toHaveLength(0);
    expect(breakpoints(calls[2])).toHaveLength(1);
    expect(ofType(events, 'usage')).toHaveLength(3);
  });

  it('sends no cache_control in a two-call run, because only a third call would read the first round', async () => {
    const { model, calls } = scripted((so) =>
      so.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use') : reply([text('Cancel within 30 minutes.')], 'end_turn'),
    );
    await run(model);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls.map(({ messages }) => messages))).not.toContain('cache_control');
  });

  it('puts the breakpoint on the last block of the second round in a three-call run, and none on the first', async () => {
    const { model, calls } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use')
        : so.length === 2
          ? reply([toolUse('t2', 'keyword_search', { terms: '1005.33', k: 2 })], 'tool_use')
          : reply([text('Done.')], 'end_turn'),
    );
    await run(model);
    expect(calls).toHaveLength(3);
    expect(breakpoints(calls[1])).toHaveLength(0);
    const lastBlocks = toolResults(calls[2]).map((result) => (Array.isArray(result.content) ? result.content : []).at(-1));
    expect(lastBlocks).toHaveLength(2);
    expect(lastBlocks[0]).not.toHaveProperty('cache_control');
    expect(lastBlocks[1]).toMatchObject({ cache_control: { type: 'ephemeral' } });
    expect(breakpoints(calls[2])).toHaveLength(1);
  });

  it('keeps the two most recent breakpoints from the second round on', async () => {
    const search = (id: string) => toolUse(id, 'search_documents', { query: 'cancel a remittance transfer', k: 2 });
    const { model, calls } = scripted((so) => (so.length < 4 ? reply([search(`t${so.length}`)], 'tool_use') : reply([text('Done.')], 'end_turn')));
    await run(model);
    expect(calls).toHaveLength(4);
    const marked = toolResults(calls[3]).map((result) => (Array.isArray(result.content) ? result.content : []).some((block) => 'cache_control' in block && block.cache_control));
    expect(marked).toEqual([false, true, true]);
  });

  it('keeps tool results in tool_use order when the tools finish in another order', async () => {
    const slow: Embedder = async (texts, inputType) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return fakeEmbedder(texts, inputType);
    };
    const { model, calls } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 }), toolUse('t2', 'keyword_search', { terms: '1005.33', k: 1 })], 'tool_use')
        : reply([text('Done.')], 'end_turn'),
    );
    const events = await run(model, { embed: slow });
    const results = toolResults(calls[1]);
    expect(results.map(({ tool_use_id }) => tool_use_id)).toEqual(['t1', 't2']);
    expect(searchResults(calls[1]).map(({ title }) => title)).toEqual(['cancel.md · § Cancellation', 'rule.txt · lines 1–3']);
    expect(ofType(events, 'step').map(({ tool }) => tool)).toEqual(['search_documents', 'keyword_search']);
  });

  it('sends one search_result per occurrence when two searches return the same chunk, and shows it once', async () => {
    const search = (id: string) => toolUse(id, 'search_documents', { query: 'cancel a remittance transfer', k: 1 });
    const { model } = scripted((so) =>
      so.length === 1 ? reply([search('t1'), search('t2')], 'tool_use') : reply([text('Cancel within 30 minutes.', [cite(0, 0), cite(1, 1)])], 'end_turn'),
    );
    const [citations] = ofType(await run(model), 'citations');
    expect(citations.results.map((result) => result.ok)).toEqual([true, true]);
    expect(citations.excerpts).toHaveLength(1);
    expect(citations.excerpts[0].blocks.map(({ cited }) => cited)).toEqual([true, true, false]);
  });

  it('ends a refused run with no citations', async () => {
    const { model, calls } = scripted(() => reply([text('I cannot help with that.')], 'refusal'));
    const events = await run(model);
    expect(calls).toHaveLength(1);
    expect(ofType(events, 'citations')).toEqual([{ type: 'citations', status: 'declined', segments: [], results: [], excerpts: [] }]);
    expect(ofType(events, 'step')).toEqual([]);
  });

  it('finishes a truncated answer as cut off, and still checks its citations', async () => {
    const { model } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 })], 'tool_use')
        : reply([text('A sender can cancel', [cite(0, 0)])], 'max_tokens'),
    );
    const [citations] = ofType(await run(model), 'citations');
    expect(citations.status).toBe('cut_off');
    expect(citations.results).toMatchObject([{ ok: true }]);
  });

  it('ends in an error that keeps the passages when max_tokens leaves no answer text', async () => {
    const { model } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 })], 'tool_use')
        : reply([{ type: 'thinking', thinking: '', signature: 's' }], 'max_tokens'),
    );
    const events = await run(model);
    expect(ofType(events, 'citations')).toEqual([]);
    expect(ofType(events, 'error')).toMatchObject([{ message: 'the model reached max_tokens before writing an answer', excerpts: [{ n: 1 }] }]);
  });

  it('ends in an error that keeps the passages when the model ends normally with no answer text', async () => {
    const { model } = scripted((so) =>
      so.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 })], 'tool_use') : reply([text(' \n')], 'end_turn'),
    );
    const events = await run(model);
    expect(ofType(events, 'citations')).toEqual([]);
    expect(ofType(events, 'error')).toMatchObject([{ message: 'the model ended without writing an answer', excerpts: [{ n: 1 }] }]);
  });

  it.each([
    ['a word', 'It is', 'designed to support', 'It is designed to support'],
    ['a colon', 'these categories:', 'knowledge', 'these categories: knowledge'],
    ['a full stop', 'a provider.', 'Member States', 'a provider. Member States'],
    ['a space', 'It is ', 'designed', 'It is designed'],
    ['a line break', 'It says:\n', 'designed', 'It says:\ndesigned'],
    ['a word, before punctuation', 'within 30 days', ', or later', 'within 30 days, or later'],
    ['a word, before a bracket', '§ 1005.33', '(b)', '§ 1005.33(b)'],
    ['a number, before a digit', '1005.', '33', '1005.33'],
    ['a number, before a letter', 'Article 97', 'a', 'Article 97a'],
    ['an initial', 'the U.', 'S. rule', 'the U.S. rule'],
    ['a quote mark', 'called “', 'liquidity cover', 'called “liquidity cover'],
    ['a hyphen', 'pre-', 'funded', 'pre-funded'],
    ['bold marks', '**', 'Refund', '**Refund'],
    ['a word, before a number', 'The sender has', '30 minutes', 'The sender has 30 minutes'],
    ['a word, before an amount', 'at most', '$50', 'at most $50'],
    ['a word, before a section sign', 'under', '§ 1005.34', 'under § 1005.34'],
    ['a colon, before bold text', 'these:', '**Refund**', 'these: **Refund**'],
    ['a year and full stop', 'in 2018.', 'Member States', 'in 2018. Member States'],
    ['a closing bracket', '(PSD2)', 'requires', '(PSD2) requires'],
    ['a numbered paragraph and full stop', '§ 1005.33(a)(1).', 'The sender', '§ 1005.33(a)(1). The sender'],
    ['a numbered paragraph, before a number', '§ 1005.33(a)(1).', '30 days', '§ 1005.33(a)(1). 30 days'],
    ['a closing bracket, before bold text', '(PSD2)', '**Refund**', '(PSD2) **Refund**'],
    ['a percentage, before an amount', 'by 5%.', '$50', 'by 5%. $50'],
    ['a percentage and full stop', 'by 5%.', 'The fee', 'by 5%. The fee'],
    ['a percent sign', '5%', 'of the amount', '5% of the amount'],
    ['a comma inside a number', '1,', '000 euros', '1,000 euros'],
    ['a colon inside a time', '10:', '30', '10:30'],
    ['capitals, before a digit', 'PSD', '2 applies', 'PSD2 applies'],
    ['a percentage in Chinese text', '费用为5%', '“商户”', '费用为5%“商户”'],
    ['a bracket in Chinese text', '指令(PSD2)', '30天', '指令(PSD2)30天'],
    ['Chinese text', '根据规则', '汇款人可以取消', '根据规则汇款人可以取消'],
  ])('joins a cited piece after %s with a space only where one is missing', async (_name, before, cited, joined) => {
    const { model } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 })], 'tool_use')
        : reply([text(before), text(cited, [cite(0, 0)])], 'end_turn'),
    );
    const [citations] = ofType(await run(model), 'citations');
    expect(citations.segments.map((segment) => segment.text).join('')).toBe(joined);
    expect(citations.segments.map(({ refs }) => refs)).toEqual([[], [0]]);
    expect(citations.results).toMatchObject([{ ok: true }]);
  });

  it('adds no space before an uncited piece, which can be the end of a word', async () => {
    const { model } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 1 })], 'tool_use')
        : reply([text('remittance transfer', [cite(0, 0)]), text('s are covered.')], 'end_turn'),
    );
    const [citations] = ofType(await run(model), 'citations');
    expect(citations.segments.map((segment) => segment.text).join('')).toBe('remittance transfers are covered.');
  });

  it('answers without any search and without citations', async () => {
    const { model } = scripted(() => reply([text('I have nothing to cite.')], 'end_turn'));
    const [citations] = ofType(await run(model), 'citations');
    expect(citations).toMatchObject({ status: 'complete', results: [], excerpts: [] });
  });

  it.each([
    ['claude-sonnet-5-6', { max_tokens: 8000, thinking: { type: 'adaptive', display: 'updates' }, output_config: { effort: 'low' } }],
    ['claude-sonnet-5-5', { max_tokens: 2000, thinking: { type: 'between_tools' } }],
  ] as const)('makes the call after round 6 on %s with tool_choice none, and sends that model its own settings on every call', async (modelId, settings) => {
    const { model, calls } = scripted((so) => (so.length <= 6 ? reply([toolUse(`t${so.length}`, 'list_documents', {})], 'tool_use') : reply([text('Final answer.')], 'end_turn')));
    const events = await run(model, { modelId });
    expect(calls).toHaveLength(7);
    calls.slice(0, 6).forEach((params) => expect(params).not.toHaveProperty('tool_choice'));
    expect(calls[6].tool_choice).toEqual({ type: 'none' });
    expect(calls[6].tools).toHaveLength(4);
    for (const params of calls) {
      expect(params).toMatchObject({ model: modelId, ...settings });
      expect('output_config' in params).toBe('output_config' in settings);
      expect(JSON.stringify(params)).not.toMatch(/"type":"any"|"type":"tool"|temperature|top_p|top_k/);
    }
    expect(ofType(events, 'step')).toHaveLength(6);
  });

  it('shows a progress note from a thinking block as the step reason, ignores empty ones, and passes every block back unchanged', async () => {
    const first = [thinking(''), thinking('Looking for the cancellation window.'), toolUse('t1', 'list_documents', {}), thinking(''), text('Checking the rule text.'), toolUse('t2', 'list_documents', {})];
    const second = [thinking(''), toolUse('t3', 'list_documents', {})];
    const { model, calls } = scripted((so) => (so.length === 1 ? reply(first, 'tool_use') : so.length === 2 ? reply(second, 'tool_use') : reply([thinking('Ready to answer.'), text('Done.')], 'end_turn')));
    const events = await run(model);
    expect(ofType(events, 'step').map(({ reason }) => reason)).toEqual(['Looking for the cancellation window.', 'Checking the rule text.', '']);
    expect(calls[2].messages[1]).toEqual({ role: 'assistant', content: first });
    expect(calls[2].messages[3]).toEqual({ role: 'assistant', content: second });
    expect(ofType(events, 'citations')[0].segments).toEqual([{ text: 'Done.', refs: [] }]);
  });

  it('only ever adds to the conversation, apart from moving cache_control', async () => {
    const { model, calls } = scripted((so) =>
      so.length <= 6 ? reply([thinking(`note ${so.length}`), toolUse(`t${so.length}`, 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use') : reply([text('Done.')], 'end_turn'),
    );
    await run(model);
    const plain = calls.map(({ messages }) => JSON.parse(JSON.stringify(messages, (key, value) => (key === 'cache_control' ? undefined : value))));
    expect(plain).toHaveLength(7);
    for (let i = 1; i < plain.length; i++) expect(plain[i].slice(0, plain[i - 1].length)).toEqual(plain[i - 1]);
  });

  describe('once the run has spent its hold', () => {
    const HOLD = RESERVE_MICRO_USD / 1e6;
    const search = (id: string) => reply([toolUse(id, 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use');
    const refusals = (events: AgentEvent[]) => ofType(events, 'step').map(({ error }) => Boolean(error?.includes('reached its spending limit')));

    it('runs no more tools, asks for the answer without changing tool_choice, and marks it cut off with its citations checked', async () => {
      const embed = vi.fn(fakeEmbedder);
      const { model, calls } = scripted((so) =>
        so.length === 1 ? costing(HOLD / 2, search('t1')) : so.length === 2 ? costing(HOLD / 2, search('t2')) : reply([text('Cancel within 30 minutes.', [cite(0, 0)])], 'end_turn'),
      );
      const events = await run(model, { embed });
      expect(calls).toHaveLength(3);
      expect(embed).toHaveBeenCalledOnce();
      expect(refusals(events)).toEqual([false, true]);
      expect(toolResults(calls[2]).map(({ tool_use_id, is_error }) => [tool_use_id, is_error])).toEqual([
        ['t1', undefined],
        ['t2', true],
      ]);
      expect(calls[2]).not.toHaveProperty('tool_choice');
      expect(ofType(events, 'citations')).toMatchObject([{ status: 'cut_off', stopped: 'spending', results: [{ ok: true }] }]);
    });

    it('sends tool_choice none when the model asks for a tool again', async () => {
      const { model, calls } = scripted((so) => (so.length === 1 ? costing(HOLD, search('t1')) : so.length === 2 ? search('t2') : reply([text('I could not finish searching.')], 'end_turn')));
      const events = await run(model);
      expect(calls.map(({ tool_choice }) => tool_choice)).toEqual([undefined, undefined, { type: 'none' }]);
      expect(refusals(events)).toEqual([true, true]);
      expect(ofType(events, 'citations')[0].status).toBe('cut_off');
    });

    it('reports an answer that then reaches max_tokens as cut off, not as finished', async () => {
      const { model } = scripted((so) => (so.length === 1 ? costing(HOLD, search('t1')) : reply([text('A sender can')], 'max_tokens')));
      const [citations] = ofType(await run(model), 'citations');
      expect(citations.status).toBe('cut_off');
      expect(citations).not.toHaveProperty('stopped');
    });

    it('ends in an error that keeps the passages when the model then writes no answer', async () => {
      const { model } = scripted((so) => (so.length === 1 ? search('t1') : so.length === 2 ? costing(HOLD, search('t2')) : reply([], 'end_turn')));
      const events = await run(model);
      expect(refusals(events)).toEqual([false, true]);
      expect(ofType(events, 'citations')).toEqual([]);
      expect(ofType(events, 'error')).toMatchObject([{ message: 'the model ended without writing an answer', excerpts: [{ n: 1 }, { n: 2 }] }]);
    });

    it('keeps searching just below the hold', async () => {
      const { model } = scripted((so) => (so.length === 1 ? costing(HOLD - 0.000002, search('t1')) : reply([text('Done.')], 'end_turn')));
      const events = await run(model);
      expect(refusals(events)).toEqual([false]);
      expect(ofType(events, 'citations')[0].status).toBe('complete');
    });

    it('leaves an answer complete when the call that passes the hold is the answer itself', async () => {
      const { model } = scripted((so) => (so.length === 1 ? search('t1') : costing(HOLD * 2, reply([text('Done.')], 'end_turn'))));
      expect(ofType(await run(model), 'citations')[0].status).toBe('complete');
    });
  });

  it('throws when the model still asks for a tool on the call after round 6', async () => {
    const { model } = scripted((so) => reply([toolUse(`t${so.length}`, 'list_documents', {})], 'tool_use'));
    await expect(run(model)).rejects.toThrow('another tool after the last round');
  });

  it('throws when the model stops for a tool call but sends no tool_use block', async () => {
    const { model, calls } = scripted(() => reply([text('Let me look that up.')], 'tool_use'));
    await expect(run(model)).rejects.toThrow('the model stopped for a tool call but sent no tool_use block');
    expect(calls).toHaveLength(1);
  });

  it('makes no model call when the signal is aborted before the start', async () => {
    const { model, calls } = scripted(() => reply([text('Never sent.')], 'end_turn'));
    const events = await run(model, { signal: AbortSignal.abort() });
    expect(calls).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('lets a model call in flight when the signal aborts finish and emit its usage, then runs no tools', async () => {
    const controller = new AbortController();
    const embed = vi.fn(fakeEmbedder);
    const { model, calls } = scripted(() => {
      controller.abort();
      return reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use');
    });
    const events = await run(model, { embed, signal: controller.signal });
    expect(calls).toHaveLength(1);
    expect(events.map(({ type }) => type)).toEqual(['usage']);
    expect(embed).not.toHaveBeenCalled();
  });

  it('throws on a stop reason it cannot handle', async () => {
    const { model } = scripted(() => reply([text('Paused.')], 'pause_turn'));
    await expect(run(model)).rejects.toThrow('unexpected stop reason pause_turn');
  });

  it('reports a model failure with the passages retrieved so far, and records usage only for calls that returned', async () => {
    const { model } = scripted((so) =>
      so.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a remittance transfer', k: 2 })], 'tool_use') : new Error('Overloaded'),
    );
    const events = await run(model);
    const [error] = ofType(events, 'error');
    expect(error.message).toBe('Overloaded');
    expect(error.excerpts.length).toBeGreaterThan(0);
    expect(error.excerpts[0]).toMatchObject({ n: 1, file: 'cancel.md' });
    expect(error.excerpts.every(({ blocks }) => blocks.every(({ cited }) => !cited))).toBe(true);
    expect(ofType(events, 'citations')).toEqual([]);
    expect(ofType(events, 'usage').filter(({ anthropic }) => anthropic)).toHaveLength(1);
  });

  it('answers an unknown tool and invalid input with error results and carries on', async () => {
    const { model, calls } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'drop_tables', {}), toolUse('t2', 'search_documents', { query: 'x', k: 50 })], 'tool_use')
        : reply([text('Sorry.')], 'end_turn'),
    );
    const events = await run(model);
    expect(toolResults(calls[1]).map(({ tool_use_id, is_error }) => [tool_use_id, is_error])).toEqual([
      ['t1', true],
      ['t2', true],
    ]);
    expect(ofType(events, 'step').every(({ error }) => Boolean(error))).toBe(true);
  });

  it('uses keyword search for a call whose query cannot be embedded, and says so', async () => {
    const failing: Embedder = async () => {
      throw new Error('Voyage is down');
    };
    const { model } = scripted((so) =>
      so.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'how long to cancel a remittance transfer' })], 'tool_use') : reply([text('Done.')], 'end_turn'),
    );
    const [step] = ofType(await run(model, { embed: failing }), 'step');
    expect(step.fallback).toBe('keyword');
    expect(step.fallbackReason).toBe('Voyage is down');
    expect(step.hits.length).toBeGreaterThan(0);
  });

  it('tells the model in the result titles that keyword search stood in, and adds no text after the tool results', async () => {
    const failing: Embedder = async () => {
      throw new Error('Voyage is down');
    };
    const { model, calls } = scripted((so) =>
      so.length === 1
        ? reply([toolUse('t1', 'search_documents', { query: 'cancel a transfer' }), toolUse('t2', 'keyword_search', { terms: 'cancel' }), toolUse('t3', 'search_documents', { query: 'zebra' })], 'tool_use')
        : reply([text('Done.')], 'end_turn'),
    );
    await run(model, { embed: failing });
    expect((calls[1].messages.at(-1)!.content as { type: string }[]).map(({ type }) => type)).toEqual(['tool_result', 'tool_result', 'tool_result']);
    const titles = toolResults(calls[1]).map(({ content }) => (content as { type: string; title?: string; text?: string }[]).map(({ title, text: body }) => title ?? body));
    expect(titles[0].length).toBeGreaterThan(0);
    expect(titles[0].every((title) => title?.endsWith(' · keyword match'))).toBe(true);
    expect(titles[1].length).toBeGreaterThan(0);
    expect(titles[1].some((title) => title?.includes('keyword match'))).toBe(false);
    expect(titles[2]).toEqual([expect.stringContaining('Semantic search was unavailable')]);
    expect(calls[1].tools?.find((tool) => 'name' in tool && tool.name === 'search_documents')).toMatchObject({ description: expect.stringContaining('"keyword match"') });
    expect(JSON.stringify(calls[1])).not.toContain('Voyage is down');
  });

  it('leaves the result titles alone when the query was embedded', async () => {
    const { model, calls } = scripted((so) => (so.length === 1 ? reply([toolUse('t1', 'search_documents', { query: 'cancel a transfer' })], 'tool_use') : reply([text('Done.')], 'end_turn')));
    await run(model);
    expect(searchResults(calls[1]).length).toBeGreaterThan(0);
    expect(searchResults(calls[1]).some(({ title }) => title.includes('keyword match'))).toBe(false);
  });

  it('cannot be pushed outside its scope by a tool argument, so a citation of what was never sent fails as unchecked', async () => {
    const outside = [toolUse('t1', 'search_documents', { query: 'settlement windows', document_ids: [fixture.ids['settlement.md']] })];
    const { model, calls } = scripted((so) => (so.length === 1 ? reply(outside, 'tool_use') : reply([text('Windows group transfers.', [cite(0, 0)])], 'end_turn')));
    const events = await run(model, { scope: [fixture.ids['cancel.md']] });
    expect(toolResults(calls[1])[0]).toMatchObject({ is_error: true });
    expect(searchResults(calls[1])).toEqual([]);
    expect(ofType(events, 'citations')[0].results).toEqual([{ ok: false, reason: 'index' }]);
  });
});

describe('anthropicModel', () => {
  it.each([
    ['claude-sonnet-5-6', 'thinking-display-updates-2026-08-18'],
    ['claude-sonnet-5-5', null],
  ] as const)('asks for progress updates by beta header on %s only when its settings do', async (modelId, beta) => {
    const sent: { headers: Headers; body: unknown }[] = [];
    const client = new Anthropic({
      apiKey: 'test',
      maxRetries: 0,
      fetch: async (_url, init) => {
        sent.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
        return new Response('{"type":"error","error":{"type":"invalid_request_error","message":"stop here"}}', { status: 400 });
      },
    });
    await expect(anthropicModel(client)({ model: modelId, ...requestSettings[modelId], messages: [] }, () => {})).rejects.toThrow('stop here');
    expect(sent).toHaveLength(1);
    expect(sent[0].headers.get('anthropic-beta')).toBe(beta);
    expect(sent[0].body).toMatchObject({ model: modelId, ...requestSettings[modelId] });
  });
});
