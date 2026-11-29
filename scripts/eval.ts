import { appendFileSync, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadManifest } from '../lib/corpus';
import { postgresDb, type Db } from '../lib/db';
import { createEmbedder, type Embedder } from '../lib/embed';
import { orQuery } from '../lib/agent/tools';
import { docRecall, firstMatchRank, isExactCode, loadQuestions, rrf, scoreRanks, type Question } from '../lib/evals';
import { INGEST_VERSION } from '../lib/ingest';
import { keywordSearch, semanticSearch, type Hit } from '../lib/search';

const K = 10;
const DEPTH = 20;
const TOP = 3;
const RRF_K = 60;
const thresholdUrl = new URL('../evals/threshold.json', import.meta.url);

const thresholdSchema = z.object({
  hitAt5: z.number().int().nonnegative(),
  of: z.number().int().positive(),
  date: z.string().min(1),
  commit: z.string().min(1),
});

export const MODES = ['semantic', 'keyword', 'rrf'] as const;
export type Mode = (typeof MODES)[number];
export type Threshold = z.infer<typeof thresholdSchema>;
export type ModeResult = { rank: number | null; recall: number; top: Hit[] };
export type EvalRow = { id: string; question: string; exactCode: boolean; modes: Record<Mode, ModeResult> };
export type Score = ReturnType<typeof scoreRows>;
export type EvalReport = { rows: EvalRow[]; scores: Record<Mode, Score>; exactCode: Record<Mode, Score> | null; tokens: number };
export type CorpusState = Awaited<ReturnType<typeof corpusState>>;

const scoreRows = (results: ModeResult[]) => ({
  ...scoreRanks(results.map(({ rank }) => rank)),
  docRecall: results.reduce((sum, { recall }) => sum + recall, 0) / results.length,
});

const scoreModes = (rows: EvalRow[]) => Object.fromEntries(MODES.map((mode) => [mode, scoreRows(rows.map((row) => row.modes[mode]))])) as Record<Mode, Score>;

export const loadThreshold = async () => (existsSync(thresholdUrl) ? thresholdSchema.parse(JSON.parse(await readFile(thresholdUrl, 'utf8'))) : null);

export const corpusState = (db: Db) =>
  db.query<{ id: string; filename: string; sha256: string; ingest_version: number }>(
    "select id::text as id, filename, sha256, ingest_version from documents where collection = 'corpus' order by filename",
  );

export const assertFresh = (state: CorpusState, documents: { filename: string; sha256: string }[]) => {
  const byName = new Map(state.map((row) => [row.filename, row]));
  const problems = documents.flatMap(({ filename, sha256 }) => {
    const row = byName.get(filename);
    if (!row) return [`${filename}: not in the database`];
    return [
      ...(row.ingest_version === INGEST_VERSION ? [] : [`${filename}: ingest version ${row.ingest_version}, expected ${INGEST_VERSION}`]),
      ...(row.sha256 === sha256 ? [] : [`${filename}: sha256 ${row.sha256.slice(0, 12)}, manifest has ${sha256.slice(0, 12)}`]),
    ];
  });
  if (problems.length) throw new Error(`The database does not match the manifest at ingest version ${INGEST_VERSION}; run npm run ingest:corpus.\n${problems.join('\n')}`);
};

export const runEval = async (
  db: Db,
  embed: Embedder,
  questions: Question[],
  documents: { filename: string; sha256: string }[],
): Promise<EvalReport> => {
  const state = await corpusState(db);
  assertFresh(state, documents);
  const documentIds = state.map(({ id }) => id);
  const { embeddings, tokens } = await embed(
    questions.map(({ question }) => question),
    'query',
  );
  const rows: EvalRow[] = [];
  for (const [i, { id, question, expected }] of questions.entries()) {
    const semantic = await semanticSearch(db, embeddings[i], { k: K, documentIds });
    const candidates = [await semanticSearch(db, embeddings[i], { k: DEPTH, documentIds }), await keywordSearch(db, orQuery(question), { k: DEPTH, documentIds })];
    const ranked: Record<Mode, Hit[]> = { semantic, keyword: candidates[1], rrf: rrf(candidates, RRF_K) };
    const modes = Object.fromEntries(
      MODES.map((mode) => {
        const hits = ranked[mode].slice(0, K);
        return [mode, { rank: firstMatchRank(hits, expected), recall: docRecall(hits, expected), top: hits.slice(0, TOP) }];
      }),
    ) as Record<Mode, ModeResult>;
    rows.push({ id, question, exactCode: isExactCode(question), modes });
  }
  const exact = rows.filter(({ exactCode }) => exactCode);
  return { rows, scores: scoreModes(rows), exactCode: exact.length ? scoreModes(exact) : null, tokens };
};

export const verdict = ({ scores: { semantic: score } }: EvalReport, threshold: Threshold | null) => {
  if (!threshold) return { code: 0, text: 'No evals/threshold.json: reporting only.' };
  const pass = score.hit5 * threshold.of >= threshold.hitAt5 * score.total;
  return {
    code: pass ? 0 : 1,
    text: `hit@5 ${score.hit5}/${score.total} ${pass ? 'meets' : 'is below'} the threshold ${threshold.hitAt5}/${threshold.of} (set ${threshold.date} from ${threshold.commit})`,
  };
};

const share = (n: number, total: number) => `${n}/${total} (${((n / total) * 100).toFixed(0)}%)`;
const hitText = ({ filename, locator, score }: Hit) => `${filename} · ${locator} · ${score.toFixed(3)}`;
const rankText = (rank: number | null) => (rank === null ? 'miss' : `rank ${rank}`);
const metricRows = (scores: Record<Mode, Score>) => [
  ['hit@1', ...MODES.map((mode) => share(scores[mode].hit1, scores[mode].total))],
  ['hit@3', ...MODES.map((mode) => share(scores[mode].hit3, scores[mode].total))],
  ['hit@5', ...MODES.map((mode) => share(scores[mode].hit5, scores[mode].total))],
  [`MRR (top ${K})`, ...MODES.map((mode) => scores[mode].mrr.toFixed(3))],
  ['doc recall@5', ...MODES.map((mode) => scores[mode].docRecall.toFixed(3))],
];
const header = ['Metric', 'semantic', 'keyword', `RRF k=${RRF_K}`];
const exactTitle = ({ rows }: EvalReport) => `Exact-code questions (${rows.filter(({ exactCode }) => exactCode).length} of ${rows.length})`;
const pad = (cells: string[]) => cells.map((cell, i) => cell.padEnd(i ? 12 : 14)).join(' ').trimEnd();

export const consoleText = (report: EvalReport, { text }: { text: string }) =>
  [
    ...report.rows.flatMap(({ id, exactCode, modes }) => [
      `${id}${exactCode ? ' [exact code]' : ''}   ${MODES.map((mode) => `${mode} ${rankText(modes[mode].rank)}`).join(' · ')}`,
      ...MODES.flatMap((mode) => [`  ${mode}`, ...modes[mode].top.map((hit, i) => `    ${i + 1}. ${hitText(hit)}`)]),
    ]),
    '',
    pad(header),
    ...metricRows(report.scores).map(pad),
    '',
    report.exactCode ? [exactTitle(report), pad(header), ...metricRows(report.exactCode).map(pad)].join('\n') : 'Exact-code questions: none in this set',
    '',
    `Voyage tokens  ${report.tokens}`,
    `Semantic as the app runs it (k=${K}); keyword and RRF from the top ${DEPTH} of each search, RRF k=${RRF_K}; ranks scored over the top ${K}. The threshold applies to semantic.`,
    text,
  ].join('\n');

const table = (rows: string[][]) => [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((cells) => `| ${cells.join(' | ')} |`)];

export const markdown = (report: EvalReport, { text }: { text: string }) =>
  [
    '### Retrieval eval',
    '',
    ...table(metricRows(report.scores)),
    '',
    ...(report.exactCode ? [`#### ${exactTitle(report)}`, '', ...table(metricRows(report.exactCode))] : ['Exact-code questions: none in this set']),
    '',
    `Voyage tokens: ${report.tokens}. Semantic as the app runs it (k=${K}); keyword and RRF from the top ${DEPTH} of each search, RRF k=${RRF_K}; ranks scored over the top ${K}. The threshold applies to semantic.`,
    '',
    text,
    '',
    '| Question | semantic | keyword | RRF | Semantic top 3 |',
    '|---|---|---|---|---|',
    ...report.rows.map(
      ({ id, exactCode, modes }) =>
        `| ${id}${exactCode ? ' (exact code)' : ''} | ${MODES.map((mode) => modes[mode].rank ?? 'miss').join(' | ')} | ${modes.semantic.top.map((hit) => hitText(hit).replaceAll('|', '\\|')).join('<br>')} |`,
    ),
    '',
  ].join('\n');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = ['DATABASE_URL', 'VOYAGE_API_KEY'].filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    console.error(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing or empty`);
    process.exit(1);
  }
  const report = await runEval(
    postgresDb(process.env.DATABASE_URL!),
    createEmbedder({ apiKey: process.env.VOYAGE_API_KEY! }),
    await loadQuestions(),
    (await loadManifest()).documents,
  );
  const result = verdict(report, await loadThreshold());
  console.log(consoleText(report, result));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(report, result));
  process.exit(result.code);
}
