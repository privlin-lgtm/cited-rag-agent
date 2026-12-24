import Anthropic from '@anthropic-ai/sdk';
import type { TextCitation } from '@anthropic-ai/sdk/resources/messages';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { checkCitations } from '../lib/agent/citations';
import { anthropicModel, lacksSpace, requestSettings, type AgentEvent } from '../lib/agent/loop';
import { SYSTEM_PROMPT } from '../lib/agent/prompt';
import { asRun, orQuery } from '../lib/agent/tools';
import { loadManifest } from '../lib/corpus';
import { postgresDb } from '../lib/db';
import { createEmbedder } from '../lib/embed';
import { loadQuestions, rrf, type Question } from '../lib/evals';
import { usdPerMTok, type PricedModel } from '../lib/pricing';
import { keywordSearch, semanticSearch } from '../lib/search';
import { cell, quantile, recordAgent, recordRun, seconds, usd, type Deps, type Row } from './compare-models';
import { assertFresh, corpusState, DEPTH, K, RRF_K } from './eval';

export const RUNS = 3;
export const EVAL_MODES = ['agent', 'one-pass'] as const;
export type EvalMode = (typeof EVAL_MODES)[number];
export type AnswerRow = Row & { mode: EvalMode; run: number; searched: boolean; saidNotFound: boolean; pass: boolean };

const SAMPLE = 8;
const MAX_FAILURES = RUNS + 1;
const SEARCHES = ['search_documents', 'keyword_search', 'hybrid_search'];

export const ONE_PASS_PROMPT = SYSTEM_PROMPT.replace(
  /How to work\n[\s\S]*?\n\n/,
  'How to work\n- One search has already been run for this question, and its results come before the question. Answer from those results alone. You cannot search again.\n\n',
).replace('what the search tools return', 'what the search results say');

const notFoundOpening = /\b(?:documents?|library|passages|sources?|results?)\b.*(?:n['’]t|\b(?:not|no|nothing))\b|(?:n['’]t|\b(?:no|none|nothing|not))\b.*\b(?:documents?|library|passages|sources?|results?)\b|\bI (?:can['’]t|cannot|can not|couldn['’]t|could not|didn['’]t|did not)\b|\boutside what\b/is;
const opening = (answer: string) => /^.*?(?<!\b\p{Lu}\.\p{Lu})[.!?](?=\s+[^\s\p{Ll}]|\s*$)/su.exec(answer)?.[0] ?? answer;
export const saysNotFound = (answer: string) => notFoundOpening.test(opening(answer));

export const askOnePass = async ({ db, embed, model }: Deps, modelId: PricedModel, scope: string[], question: string, emit: (event: AgentEvent) => void) => {
  const { embeddings } = await embed([question], 'query');
  const options = { k: DEPTH, documentIds: scope };
  const hits = rrf([await semanticSearch(db, embeddings[0], options), await keywordSearch(db, orQuery(question), options)], RRF_K).slice(0, K);
  const found = asRun({ query: question }, hits);
  emit({ type: 'step', round: 1, reason: 'one hybrid search', tool: 'hybrid_search', input: found.input, hits: found.hits });
  const message = await model(
    { model: modelId, ...requestSettings[modelId], system: ONE_PASS_PROMPT, messages: [{ role: 'user', content: [...found.content, { type: 'text', text: question }] }] },
    () => {},
  );
  emit({ type: 'usage', anthropic: message.usage });
  if (message.stop_reason === 'refusal') return emit({ type: 'citations', status: 'declined', segments: [], results: [], excerpts: [] });
  if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'max_tokens') throw new Error(`unexpected stop reason ${message.stop_reason}`);
  const blocks = message.content.flatMap((block) => (block.type === 'text' ? [block] : []));
  if (!blocks.some(({ text }) => text.trim())) throw new Error('the model wrote no answer');
  const citations: TextCitation[] = blocks.flatMap((block) => block.citations ?? []);
  const sent = found.entries.map((entry, index) => ({ ...entry, index, round: 1 }));
  const { results, excerpts } = await checkCitations(db, sent, new Set(scope), citations, () => null);
  emit({ type: 'citations', status: message.stop_reason === 'end_turn' ? 'complete' : 'cut_off', segments: blocks.map((block, i) => ({ text: i && lacksSpace(blocks[i - 1].text, block) ? ` ${block.text}` : block.text, refs: [] })), results, excerpts });
};

const grade = (mode: EvalMode, run: number, { row, events }: Awaited<ReturnType<typeof recordRun>>): AnswerRow => {
  const steps = events.flatMap((event) => (event.type === 'step' ? [event] : []));
  const searched = steps.some(({ tool, error }) => SEARCHES.includes(tool) && !error);
  const saidNotFound = saysNotFound(row.answer);
  const checked = row.status === 'complete' && row.passed === row.citations;
  return { ...row, mode, run, searched, saidNotFound, pass: checked && (row.notCovered ? saidNotFound : searched && row.rightSource === true) };
};

export const evalAnswers = async (
  deps: Deps,
  { questions, documents, modelId, maxUsd, onRow }: { questions: Question[]; documents: { filename: string; sha256: string }[]; modelId: PricedModel; maxUsd: number; onRow: (rows: AnswerRow[]) => void },
) => {
  const state = await corpusState(deps.db);
  assertFresh(state, documents);
  const scope = state.map(({ id }) => id);
  const rows: AnswerRow[] = [];
  for (const [i, item] of questions.entries())
    for (let run = 1; run <= RUNS; run++)
      for (const mode of (i + run) % 2 ? EVAL_MODES : [...EVAL_MODES].reverse()) {
        if (rows.reduce((sum, row) => sum + row.costUsd, 0) >= maxUsd) return { rows, capped: true };
        const recorded = mode === 'agent' ? await recordAgent(deps, modelId, scope, item) : await recordRun(modelId, item, (emit) => askOnePass(deps, modelId, scope, item.question, emit));
        rows.push(grade(mode, run, recorded));
        onRow(rows);
        const latest = rows.filter((row) => row.mode === mode).slice(-MAX_FAILURES);
        if (latest.length === MAX_FAILURES && latest.every(({ status }) => status === 'error'))
          throw new Error(`Stopped: ${mode} failed ${MAX_FAILURES} answers in a row, last with: ${latest[MAX_FAILURES - 1].error}`);
      }
  return { rows, capped: false };
};

export const byQuestion = (rows: AnswerRow[], mode: EvalMode) => {
  const own = rows.filter((row) => row.mode === mode);
  return [...new Set(own.map(({ id }) => id))].map((id) => {
    const answers = own.filter((row) => row.id === id);
    return { id, notCovered: answers[0].notCovered, passed: answers.filter(({ pass }) => pass).length, runs: answers.length, costUsd: answers.reduce((sum, row) => sum + row.costUsd, 0) };
  });
};

export const summary = (rows: AnswerRow[], mode: EvalMode): [string, string][] => {
  const own = rows.filter((row) => row.mode === mode);
  const full = byQuestion(rows, mode).filter(({ runs }) => runs === RUNS);
  const covered = own.filter(({ notCovered }) => !notCovered);
  const passing = own.filter(({ pass }) => pass).length;
  const total = own.reduce((sum, row) => sum + row.costUsd, 0);
  const latencies = own.map(({ latencyMs }) => latencyMs);
  const passAll = (questions: typeof full) => `${questions.filter(({ passed }) => passed === RUNS).length}/${questions.length}`;
  const count = (test: (row: AnswerRow) => boolean) => String(own.filter(test).length);
  return [
    [`pass^${RUNS}, all questions`, passAll(full)],
    [`pass^${RUNS}, answerable`, passAll(full.filter(({ notCovered }) => !notCovered))],
    [`pass^${RUNS}, not covered`, passAll(full.filter(({ notCovered }) => notCovered))],
    ['Answers that passed', `${passing}/${own.length}`],
    ['Right source cited', `${covered.filter(({ rightSource }) => rightSource).length}/${covered.length}`],
    ['Citations passed', `${own.reduce((sum, row) => sum + row.passed, 0)}/${own.reduce((sum, row) => sum + row.citations, 0)}`],
    ['Answerable, no search run', `${covered.filter(({ searched, status }) => !searched && status !== 'error').length}/${covered.length}`],
    ['Errors', count(({ status }) => status === 'error')],
    ['Declined', count(({ status }) => status === 'declined')],
    ['Cut off', count(({ status }) => status === 'cut_off')],
    ['Keyword fallbacks', String(own.reduce((sum, row) => sum + row.keywordFallbacks, 0))],
    ['Total cost', usd(total)],
    ['Cost per answer', own.length ? usd(total / own.length) : 'n/a'],
    ['Cost per answer that passed', passing ? usd(total / passing) : 'n/a'],
    ['Median time', seconds(quantile(latencies, 0.5))],
    ['95th percentile time', seconds(quantile(latencies, 0.95))],
  ];
};

export const sample = <T>(items: T[], size: number) => (items.length <= size ? items : Array.from({ length: size }, (_, i) => items[Math.floor((i * items.length) / size)]));

const failReason = (row: AnswerRow) =>
  [
    ...(row.status === 'complete' ? [] : [row.error ? `${row.status}: ${row.error}` : row.status]),
    ...(row.passed === row.citations ? [] : [`${row.citations - row.passed} citations failed the check`]),
    ...(row.notCovered ? (row.saidNotFound ? [] : ['did not open by saying it is not covered']) : [...(row.searched ? [] : ['no search run']), ...(row.rightSource ? [] : ['no expected page cited'])]),
  ].join('; ');

const block = (row: AnswerRow, note: string) => ['', `### ${row.id} · ${row.mode} · run ${row.run}`, '', row.question, '', note, '', `Cited: ${row.cited.join('; ') || 'none'}`, '', ...(row.answer || '(none)').split('\n').map((line) => `> ${line}`)];

export const report = (rows: AnswerRow[], { modelId, capped, asked }: { modelId: string; capped: boolean; asked: number }) => {
  const columns = EVAL_MODES.map((mode) => summary(rows, mode));
  const scores = EVAL_MODES.map((mode) => byQuestion(rows, mode));
  const ids = [...new Set(rows.map(({ id }) => id))];
  const score = (i: number, id: string) => scores[i].find((entry) => entry.id === id);
  const show = (i: number, id: string) => {
    const entry = score(i, id);
    return entry ? `${entry.passed}/${entry.runs}, ${usd(entry.costUsd / entry.runs)}` : 'not run';
  };
  const agentOnly = ids.filter((id) => score(0, id)?.passed === RUNS && score(1, id)?.runs === RUNS && score(1, id)!.passed < RUNS);
  const failing = rows.filter(({ pass }) => !pass);
  const hedged = rows.filter(({ pass, notCovered, saidNotFound }) => pass && !notCovered && saidNotFound);
  return [
    '# Answer evals',
    '',
    `Model: ${modelId}. Each question is asked ${RUNS} times in each mode; pass^${RUNS} counts the questions whose ${RUNS} answers all pass.`,
    ...(capped ? ['', `**Stopped at the spend cap after ${rows.length} of ${asked * RUNS * EVAL_MODES.length} answers.** Questions without all their answers are left out of the pass^3 rows.`] : []),
    '',
    `| | ${EVAL_MODES.join(' | ')} |`,
    '|---|---|---|',
    ...columns[0].map(([name, value], i) => `| ${name} | ${value} | ${columns[1][i][1]} |`),
    '',
    '## By question',
    '',
    'Answers that passed, and the average cost of one answer.',
    '',
    `| Question | ${EVAL_MODES.join(' | ')} |`,
    '|---|---|---|',
    ...ids.map((id) => `| ${cell(id)} | ${show(0, id)} | ${show(1, id)} |`),
    '',
    `The agent passed all ${RUNS} and one pass did not: ${agentOnly.join(', ') || 'none'}.`,
    '',
    '## Passing answers to read',
    '',
    'The checks can pass an answer that is quietly wrong. Read these against their sources.',
    ...EVAL_MODES.flatMap((mode) => sample(rows.filter((row) => row.pass && row.mode === mode), SAMPLE)).flatMap((row) => block(row, 'Right / partly / wrong: ')),
    '',
    '## Passing answers that open by saying something is missing',
    '',
    hedged.map(({ id, mode, run }) => `${id} (${mode}, run ${run})`).join(', ') || 'none',
    '',
    '## Not-covered answers that passed',
    '',
    'Only the wording of the first sentence was checked. Look for one that goes on to answer anyway.',
    '',
    ...rows.filter(({ pass, notCovered }) => pass && notCovered).map((row) => `- ${row.id} (${row.mode}, run ${row.run}, ${row.citations} citations): ${opening(row.answer).replace(/\s+/g, ' ')}`),
    '',
    '## Failing answers',
    ...(failing.length ? failing.flatMap((row) => block(row, `Failed: ${failReason(row)}`)) : ['', 'none']),
    '',
  ].join('\n');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { 'max-usd': { type: 'string' }, limit: { type: 'string' }, model: { type: 'string', default: 'claude-sonnet-5-6' } } });
  const options = z
    .object({ 'max-usd': z.coerce.number().positive(), limit: z.coerce.number().int().positive().optional(), model: z.enum(Object.keys(usdPerMTok) as [PricedModel, ...PricedModel[]]) })
    .parse(values);
  const keys = z.object({ DATABASE_URL: z.url(), ANTHROPIC_API_KEY: z.string().min(1), VOYAGE_API_KEY: z.string().min(1) }).parse(process.env);
  mkdirSync('evals/answers', { recursive: true });
  const base = join('evals/answers', `answers-${options.model}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const questions = (await loadQuestions()).slice(0, options.limit);
  const { rows, capped } = await evalAnswers(
    { db: postgresDb(keys.DATABASE_URL), embed: createEmbedder({ apiKey: keys.VOYAGE_API_KEY }), model: anthropicModel(new Anthropic({ apiKey: keys.ANTHROPIC_API_KEY })) },
    {
      questions,
      documents: (await loadManifest()).documents,
      modelId: options.model,
      maxUsd: options['max-usd'],
      onRow: (soFar) => {
        writeFileSync(`${base}.json`, `${JSON.stringify(soFar, null, 2)}\n`);
        const row = soFar[soFar.length - 1];
        console.log(`${row.id.padEnd(34)} ${row.mode.padEnd(8)} run ${row.run} ${row.pass ? 'pass' : 'FAIL'} ${row.passed}/${row.citations} ${usd(row.costUsd)} ${seconds(row.latencyMs)}${row.pass ? '' : ` ${failReason(row)}`}`);
      },
    },
  );
  writeFileSync(`${base}.md`, report(rows, { modelId: options.model, capped, asked: questions.length }));
  for (const mode of EVAL_MODES) console.log(`\n${mode}\n${summary(rows, mode).map(([name, value]) => `  ${name.padEnd(27)} ${value}`).join('\n')}`);
  if (capped) console.log(`\nstopped at the $${options['max-usd']} cap after ${rows.length} of ${questions.length * RUNS * EVAL_MODES.length} answers`);
  console.log(`\nwrote ${base}.json and ${base}.md`);
  process.exit(0);
}
