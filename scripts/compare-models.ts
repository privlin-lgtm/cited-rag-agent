import Anthropic from '@anthropic-ai/sdk';
import type { Usage } from '@anthropic-ai/sdk/resources/messages';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { anthropicModel, requestSettings, runAgent, type AgentEvent, type ModelCall } from '../lib/agent/loop';
import { loadManifest } from '../lib/corpus';
import { postgresDb, type Db } from '../lib/db';
import { createEmbedder, type Embedder } from '../lib/embed';
import { firstMatchRank, loadQuestions, type Question } from '../lib/evals';
import { costUsd, type PricedModel, type TokenCounts } from '../lib/pricing';
import { assertFresh, corpusState } from './eval';

const MODELS = ['claude-sonnet-5-5', 'claude-sonnet-5-6'] as const satisfies readonly PricedModel[];
const efforts = ['low', 'medium', 'high'] as const;
export type Deps = { db: Db; embed: Embedder; model: ModelCall };
export type Row = TokenCounts & {
  id: string;
  model: PricedModel;
  question: string;
  notCovered: boolean;
  status: 'complete' | 'cut_off' | 'declined' | 'error';
  error: string | null;
  answer: string;
  segments: { text: string; citations: string[] }[];
  citations: number;
  passed: number;
  rightSource: boolean | null;
  cited: string[];
  steps: number;
  blankReasons: number;
  keywordFallbacks: number;
  costUsd: number;
  latencyMs: number;
};

export const recordRun = async (modelId: PricedModel, item: Question, run: (emit: (event: AgentEvent) => void) => Promise<unknown>): Promise<{ row: Row; events: AgentEvent[] }> => {
  const started = performance.now();
  const events: AgentEvent[] = [];
  const failure = await run((event) => events.push(event)).then(
    () => null,
    (error: Error) => error.message,
  );
  const latencyMs = Math.round(performance.now() - started);
  const usages = events.flatMap((event): Usage[] => (event.type === 'usage' ? [event.anthropic] : []));
  const total = (count: (usage: Usage) => number | null) => usages.reduce((sum, usage) => sum + (count(usage) ?? 0), 0);
  const counts = {
    inputTokens: total((usage) => usage.input_tokens),
    outputTokens: total((usage) => usage.output_tokens),
    cacheReadTokens: total((usage) => usage.cache_read_input_tokens),
    cacheWriteTokens: total((usage) => usage.cache_creation_input_tokens),
  };
  const steps = events.flatMap((event) => (event.type === 'step' ? [event] : []));
  const ended = events.find((event) => event.type === 'citations');
  const reported = events.find((event) => event.type === 'error');
  const results = ended?.results ?? [];
  const shown = new Set(results.flatMap((result) => (result.ok ? [result.excerpt] : [])));
  const sourceOf = (result: (typeof results)[number]) => {
    if (!result.ok) return `failed: ${result.reason}`;
    const { file, locator } = ended!.excerpts.find(({ n }) => n === result.excerpt)!;
    return `${file} · ${locator}`;
  };
  const passing = (ended?.excerpts ?? []).filter(({ n }) => shown.has(n));
  const row: Row = {
    id: item.id,
    model: modelId,
    question: item.question,
    notCovered: 'notCovered' in item,
    status: ended?.status ?? 'error',
    error: failure ?? reported?.message ?? null,
    answer: (ended?.segments ?? []).map(({ text }) => text).join(''),
    segments: (ended?.segments ?? []).map(({ text, refs }) => ({ text, citations: refs.map((ref) => sourceOf(results[ref])) })),
    citations: results.length,
    passed: results.filter(({ ok }) => ok).length,
    rightSource: 'notCovered' in item ? null : firstMatchRank(passing.map(({ file, locator }) => ({ filename: file, locator })), item.expected) !== null,
    cited: passing.map(({ file, locator }) => `${file} · ${locator}`),
    steps: steps.length,
    blankReasons: steps.filter(({ reason }) => !reason).length,
    keywordFallbacks: steps.filter(({ fallback }) => fallback).length,
    ...counts,
    costUsd: costUsd(modelId, counts),
    latencyMs,
  };
  return { row, events };
};

export const recordAgent = (deps: Deps, modelId: PricedModel, scope: string[], item: Question) =>
  recordRun(modelId, item, (emit) => runAgent({ ...deps, modelId, scope, sourceUrlOf: () => null, signal: new AbortController().signal }, item.question, emit));

export const compare = async (
  deps: Deps,
  { questions, documents, maxUsd, onRow }: { questions: Question[]; documents: { filename: string; sha256: string }[]; maxUsd: number; onRow: (rows: Row[]) => void },
) => {
  const state = await corpusState(deps.db);
  assertFresh(state, documents);
  const scope = state.map(({ id }) => id);
  const rows: Row[] = [];
  for (const [i, item] of questions.entries()) {
    if (rows.reduce((sum, row) => sum + row.costUsd, 0) >= maxUsd) break;
    for (const model of i % 2 ? [...MODELS].reverse() : MODELS) {
      rows.push((await recordAgent(deps, model, scope, item)).row);
      onRow(rows);
      const latest = rows.filter((row) => row.model === model).slice(-3);
      if (latest.length === 3 && latest.every(({ status }) => status === 'error')) throw new Error(`Stopped: ${model} failed three questions in a row, last with: ${latest[2].error}`);
    }
  }
  return rows;
};

export const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * q) - 1)] ?? 0;
export const usd = (value: number) => `$${value.toFixed(4)}`;
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export const summary = (rows: Row[]): [string, string][] => {
  const covered = rows.filter(({ notCovered }) => !notCovered);
  const sum = (value: (row: Row) => number) => rows.reduce((total, row) => total + value(row), 0);
  const latencies = rows.map(({ latencyMs }) => latencyMs);
  return [
    ['Questions', String(rows.length)],
    ['Right source cited', `${covered.filter(({ rightSource }) => rightSource).length}/${covered.length}`],
    ['Not covered, cited nothing', `${rows.filter(({ notCovered, status, citations }) => notCovered && status === 'complete' && !citations).length}/${rows.length - covered.length}`],
    ['Citations passed', `${sum(({ passed }) => passed)}/${sum(({ citations }) => citations)}`],
    ['Errors', String(rows.filter(({ status }) => status === 'error').length)],
    ['Declined', String(rows.filter(({ status }) => status === 'declined').length)],
    ['Cut off', String(rows.filter(({ status }) => status === 'cut_off').length)],
    ['Steps with no reason', `${sum(({ blankReasons }) => blankReasons)}/${sum(({ steps }) => steps)}`],
    ['Keyword fallbacks', String(sum(({ keywordFallbacks }) => keywordFallbacks))],
    ['Total cost', usd(sum(({ costUsd: cost }) => cost))],
    ['Cost per question', usd(sum(({ costUsd: cost }) => cost) / Math.max(1, rows.length))],
    ['Highest cost', usd(Math.max(0, ...rows.map(({ costUsd: cost }) => cost)))],
    ['Median time', seconds(quantile(latencies, 0.5))],
    ['95th percentile time', seconds(quantile(latencies, 0.95))],
  ];
};

export const cell = (text: string) => text.replaceAll('|', '\\|').replace(/\r?\n/g, '<br>');

export const report = (rows: Row[], effort: string) => {
  const columns = MODELS.map((model) => summary(rows.filter((row) => row.model === model)));
  const ids = [...new Set(rows.map(({ id }) => id))];
  return [
    '# Old and new model on the same questions',
    '',
    `Effort for claude-sonnet-5-6: ${effort}`,
    '',
    `| | ${MODELS.join(' | ')} |`,
    '|---|---|---|',
    ...columns[0].map(([name, value], i) => `| ${name} | ${value} | ${columns[1][i][1]} |`),
    ...ids.flatMap((id) => {
      const pair = MODELS.map((model) => rows.find((row) => row.id === id && row.model === model));
      const line = (name: string, value: (row: Row) => string) => `| ${name} | ${pair.map((row) => (row ? cell(value(row)) : 'not run')).join(' | ')} |`;
      const first = pair.find((row) => row)!;
      return [
        '',
        `## ${id}${first.notCovered ? ' (not covered by the documents)' : ''}`,
        '',
        first.question,
        '',
        `| | ${MODELS.join(' | ')} |`,
        '|---|---|---|',
        line('Status', (row) => (row.error ? `${row.status}: ${row.error}` : row.status)),
        line('Right source', (row) => (row.rightSource === null ? 'n/a' : row.rightSource ? 'yes' : 'no')),
        line('Citations passed', (row) => `${row.passed}/${row.citations}`),
        line('Cost and time', (row) => `${usd(row.costUsd)}, ${seconds(row.latencyMs)}, ${row.steps} steps`),
        line('Cited', (row) => row.cited.join('\n') || 'none'),
        line('Answer', (row) => row.answer || '(none)'),
      ];
    }),
    '',
  ].join('\n');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { 'max-usd': { type: 'string' }, limit: { type: 'string' }, 'prompt-checks': { type: 'boolean', default: false }, effort: { type: 'string', default: requestSettings['claude-sonnet-5-6'].output_config?.effort ?? undefined } } });
  const options = z
    .object({ 'max-usd': z.coerce.number().positive(), limit: z.coerce.number().int().positive().optional(), 'prompt-checks': z.boolean(), effort: z.enum(efforts) })
    .parse(values);
  const keys = z.object({ DATABASE_URL: z.url(), ANTHROPIC_API_KEY: z.string().min(1), VOYAGE_API_KEY: z.string().min(1) }).parse(process.env);
  const call = anthropicModel(new Anthropic({ apiKey: keys.ANTHROPIC_API_KEY }));
  mkdirSync('evals/answers', { recursive: true });
  const base = join('evals/answers', `compare-${options.effort}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const rows = await compare(
    {
      db: postgresDb(keys.DATABASE_URL),
      embed: createEmbedder({ apiKey: keys.VOYAGE_API_KEY }),
      model: (params, onText) => call(params.model === 'claude-sonnet-5-6' ? { ...params, output_config: { ...params.output_config, effort: options.effort } } : params, onText),
    },
    {
      questions: (await loadQuestions(options['prompt-checks'] ? 'prompt-checks.json' : 'questions.json')).slice(0, options.limit),
      documents: (await loadManifest()).documents,
      maxUsd: options['max-usd'],
      onRow: (soFar) => {
        writeFileSync(`${base}.json`, `${JSON.stringify(soFar, null, 2)}\n`);
        const row = soFar[soFar.length - 1];
        console.log(`${row.id.padEnd(34)} ${row.model} ${row.status.padEnd(8)} ${row.passed}/${row.citations} ${usd(row.costUsd)} ${seconds(row.latencyMs)}${row.error ? ` ${row.error}` : ''}`);
      },
    },
  );
  writeFileSync(`${base}.md`, report(rows, options.effort));
  for (const model of MODELS) console.log(`\n${model}\n${summary(rows.filter((row) => row.model === model)).map(([name, value]) => `  ${name.padEnd(27)} ${value}`).join('\n')}`);
  console.log(`\nwrote ${base}.json and ${base}.md`);
  process.exit(0);
}
