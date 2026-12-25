import type Anthropic from '@anthropic-ai/sdk';
import type { BetaThinkingConfigAdaptive } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type {
  Message,
  MessageParam,
  OutputConfig,
  SearchResultBlockParam,
  TextBlock,
  TextBlockParam,
  TextCitation,
  ThinkingConfigBetweenTools,
  ToolResultBlockParam,
  ToolUseBlock,
  Usage,
} from '@anthropic-ai/sdk/resources/messages';
import type { Db } from '../db';
import type { Embedder } from '../embed';
import { RESERVE_MICRO_USD } from '../limits';
import { costUsd, tokenCounts, type PricedModel } from '../pricing';
import { checkCitations, type CitationCheck, type Excerpt, type SentResult } from './citations';
import { SYSTEM_PROMPT } from './prompt';
import { failed, runTool, tools } from './tools';

type StreamParams = Parameters<Anthropic['messages']['stream']>[0];
export type RequestSettings = { max_tokens: number; thinking: ThinkingConfigBetweenTools | BetaThinkingConfigAdaptive; output_config?: OutputConfig };
export type ModelParams = Omit<StreamParams, keyof RequestSettings> & RequestSettings;

export const MAX_ROUNDS = 6;
export const requestSettings: Record<PricedModel, RequestSettings> = {
  'claude-sonnet-5-6': { max_tokens: 8000, thinking: { type: 'adaptive', display: 'updates' }, output_config: { effort: 'low' } },
  'claude-sonnet-5-5': { max_tokens: 2000, thinking: { type: 'between_tools' } },
};
const UPDATES_BETA = 'thinking-display-updates-2026-08-18';
const EXCERPTS_ON_ERROR = 5;
const OVER_HOLD = 'Not run: this question has reached its spending limit, so the answer has to come from the results so far, with no more tool calls.';

export type ModelCall = (params: ModelParams, onText: (delta: string) => void) => Promise<Message>;

export const anthropicModel =
  (client: Anthropic): ModelCall =>
  (params, onText) => {
    const updates = 'display' in params.thinking && params.thinking.display === 'updates';
    const stream = client.messages.stream(params as StreamParams, updates ? { headers: { 'anthropic-beta': UPDATES_BETA } } : undefined);
    stream.on('text', onText);
    return stream.finalMessage();
  };

export type StepEvent = {
  type: 'step';
  round: number;
  reason: string;
  tool: string;
  input: unknown;
  hits: { file: string; locator: string; score: number | null }[];
  fallback?: 'keyword';
  fallbackReason?: string;
  error?: string;
  stopped?: 'spending';
};

export type AgentEvent =
  | StepEvent
  | { type: 'answer'; text: string }
  | { type: 'citations'; status: 'complete' | 'cut_off' | 'declined'; stopped?: 'spending'; segments: { text: string; refs: number[] }[]; results: CitationCheck[]; excerpts: Excerpt[] }
  | { type: 'error'; message: string; excerpts: Excerpt[] }
  | { type: 'usage'; anthropic: Usage };

export type AgentDeps = {
  model: ModelCall;
  modelId: PricedModel;
  db: Db;
  embed: Embedder;
  scope: string[];
  sourceUrlOf: (documentId: string) => string | null;
  signal: AbortSignal;
};

type Breakpoint = { cache_control?: SearchResultBlockParam['cache_control'] };

const fallbackExcerpts = (sent: SentResult[], sourceUrlOf: AgentDeps['sourceUrlOf']): Excerpt[] => {
  const seen = new Set<string>();
  return [...sent]
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))
    .filter((entry) => !seen.has(entry.chunkId) && seen.add(entry.chunkId))
    .slice(0, EXCERPTS_ON_ERROR)
    .map((entry, i) => ({
      n: i + 1,
      chunkId: entry.chunkId,
      documentId: entry.documentId,
      file: entry.file,
      locator: entry.locator,
      sourceUrl: sourceUrlOf(entry.documentId),
      blocks: entry.blocks.map((block) => ({ text: block, cited: false })),
    }));
};

const spacedJoins = [
  [/([\p{Script=Latin}),;:%]|(\p{Script=Latin}{2}|[)%])[.!?])$/u, /^\p{Script=Latin}/u],
  [/\d[.!?]$/, /^\p{Lu}\p{Ll}/u],
  [/(\p{Ll}|[)%]|[\p{Script=Latin})%][,;:]|(\p{Script=Latin}{2}|[)%])[.!?])$/u, /^(\d|[$€£§“]|\*\*[\p{Script=Latin}\d$€£§“])/u],
];
const unspacedScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const lacksSpace = (before: string, { text, citations }: TextBlock) =>
  Boolean(citations?.length) && !unspacedScript.test(before + text) && spacedJoins.some(([end, start]) => end.test(before) && start.test(text));

export const answerSegments = (blocks: TextBlock[]) => {
  let next = 0;
  return blocks.map((block, i) => ({ text: i && lacksSpace(blocks[i - 1].text, block) ? ` ${block.text}` : block.text, refs: (block.citations ?? []).map(() => next++) }));
};

const reasons = (message: Message, uses: ToolUseBlock[]) => {
  const out: string[] = [];
  let pending: string[] = [];
  for (const block of message.content) {
    if (block.type === 'text') pending.push(block.text);
    else if (block.type === 'thinking' && block.thinking) pending.push(block.thinking);
    else if (block.type === 'tool_use') {
      out.push(pending.join(' ').trim());
      pending = [];
    }
  }
  if (pending.length && out.length) out[out.length - 1] = `${out[out.length - 1]} ${pending.join(' ')}`.trim();
  return uses.map((_, i) => out[i] ?? '');
};

export const runAgent = async (deps: AgentDeps, question: string, emit: (event: AgentEvent) => void) => {
  const scope = new Set(deps.scope);
  const messages: MessageParam[] = [{ role: 'user', content: [{ type: 'text', text: question }] }];
  const sent: SentResult[] = [];
  const breakpoints: Breakpoint[] = [];
  let spentUsd = 0;
  let refusedRounds = 0;

  for (let round = 0; ; round++) {
    if (deps.signal.aborted) return 'abandoned' as const;
    const params: ModelParams = {
      model: deps.modelId,
      ...requestSettings[deps.modelId],
      system: SYSTEM_PROMPT,
      tools,
      messages,
      ...(round === MAX_ROUNDS || refusedRounds > 1 ? { tool_choice: { type: 'none' as const } } : {}),
    };
    let message: Message;
    try {
      message = await deps.model(params, (text) => emit({ type: 'answer', text }));
    } catch (error) {
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error), excerpts: fallbackExcerpts(sent, deps.sourceUrlOf) });
      return;
    }
    emit({ type: 'usage', anthropic: message.usage });
    spentUsd += costUsd(deps.modelId, tokenCounts(message.usage));
    messages.push({ role: 'assistant', content: message.content });
    if (deps.signal.aborted) return 'abandoned' as const;

    if (message.stop_reason === 'refusal') {
      emit({ type: 'citations', status: 'declined', segments: [], results: [], excerpts: [] });
      return;
    }

    if (message.stop_reason === 'end_turn' || message.stop_reason === 'max_tokens') {
      const blocks = message.content.flatMap((block) => (block.type === 'text' ? [block] : []));
      if (!blocks.some(({ text }) => text.trim())) {
        emit({ type: 'error', message: message.stop_reason === 'max_tokens' ? 'the model reached max_tokens before writing an answer' : 'the model ended without writing an answer', excerpts: fallbackExcerpts(sent, deps.sourceUrlOf) });
        return;
      }
      const citations: TextCitation[] = blocks.flatMap((block) => block.citations ?? []);
      const { results, excerpts } = await checkCitations(deps.db, sent, scope, citations, deps.sourceUrlOf);
      const finished = message.stop_reason === 'end_turn';
      const stopped = finished && refusedRounds > 0;
      emit({
        type: 'citations',
        status: finished && !stopped ? 'complete' : 'cut_off',
        ...(stopped ? { stopped: 'spending' as const } : {}),
        segments: answerSegments(blocks),
        results,
        excerpts,
      });
      return;
    }

    if (message.stop_reason !== 'tool_use') throw new Error(`unexpected stop reason ${message.stop_reason}`);
    if (round === MAX_ROUNDS) throw new Error('the model asked for another tool after the last round');

    const uses = message.content.filter((block): block is ToolUseBlock => block.type === 'tool_use');
    if (!uses.length) throw new Error('the model stopped for a tool call but sent no tool_use block');
    const texts = reasons(message, uses);
    const overHold = spentUsd * 1e6 >= RESERVE_MICRO_USD;
    if (overHold) refusedRounds++;
    const runs = await Promise.all(uses.map((use) => (overHold ? failed(use.input, OVER_HOLD) : runTool({ db: deps.db, embed: deps.embed, scope }, use.name, use.input))));
    const toolResults: ToolResultBlockParam[] = uses.map((use, i) => {
      const run = runs[i];
      for (const entry of run.entries) sent.push({ ...entry, index: sent.length, round: round + 1 });
      emit({ type: 'step', round: round + 1, reason: texts[i], tool: use.name, input: run.input, hits: run.hits, fallback: run.fallback, fallbackReason: run.fallbackReason, error: run.error, ...(overHold ? { stopped: 'spending' as const } : {}) });
      return {
        type: 'tool_result',
        tool_use_id: use.id,
        content: run.content,
        ...(run.isError ? { is_error: true } : {}),
      };
    });

    const lastResult = toolResults[toolResults.length - 1];
    const lastBlock = (lastResult.content as (SearchResultBlockParam | TextBlockParam)[]).at(-1);
    if (lastBlock && round > 0 && !overHold) {
      lastBlock.cache_control = { type: 'ephemeral' };
      breakpoints.push(lastBlock);
      if (breakpoints.length > 2) delete breakpoints.shift()?.cache_control;
    }
    messages.push({ role: 'user', content: toolResults });
  }
};
