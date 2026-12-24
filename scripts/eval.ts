import { appendFileSync, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadManifest } from '../lib/corpus';
import { postgresDb, type Db } from '../lib/db';
import { createEmbedder, EMBEDDING_MODEL, type Embedder } from '../lib/embed';
import { orQuery } from '../lib/agent/tools';
import { allPassagesFound, docRecall, firstMatchRank, isExactCode, loadQuestions, notFoundPasses, rrf, scoreRanks, type Question } from '../lib/evals';
import { INGEST_VERSION } from '../lib/ingest';
import { estimateTokens } from '../lib/ingest/chunk';
import { keywordSections, semanticSections, wholeSections, type Hit } from '../lib/search';

export const K = 10;
const DEPTH = 20;
const TOP = 3;
const RRF_K = 60;
const thresholdUrl = new URL('../evals/threshold.json', import.meta.url);
export const TRACE_DIR = new URL('../evals/traces/', import.meta.url);

export const thresholdSchema = z.object({
  hitAt5: z.number().int().nonnegative(),
  of: z.number().int().positive(),
  date: z.string().min(1),
  commit: z.string().min(1),
  notFoundCutoff: z.number().gt(0).lt(1).optional(),
  notFoundPass: z.number().int().nonnegative().optional(),
  notFoundOf: z.number().int().positive().optional(),
}).refine(({ notFoundCutoff, notFoundPass, notFoundOf }) => {
  const set = [notFoundCutoff, notFoundPass, notFoundOf].filter((value) => value !== undefined).length;
  return set === 0 || (set === 3 && notFoundPass! <= notFoundOf!);
}, 'notFoundCutoff, notFoundPass and notFoundOf go together, with notFoundPass at most notFoundOf');

export const MODES = ['semantic', 'keyword', 'rrf'] as const;
export type Mode = (typeof MODES)[number];
export type Threshold = z.infer<typeof thresholdSchema>;
export type ModeResult = { rank: number | null; docRecall: number | null; top: Hit[] };
export type EvalRow = {
  id: string;
  question: string;
  notCovered: 'near-miss' | 'out-of-corpus' | null;
  exactCode: boolean;
  topScore: number | null;
  modes: Record<Mode, ModeResult>;
  terms?: { terms: string; rank: number | null; top: Hit[] };
  allPassages?: boolean;
};
export type Score = ReturnType<typeof scoreRows>;
type RankScore = ReturnType<typeof scoreRanks>;
export type EvalReport = {
  rows: EvalRow[];
  scores: Record<Mode, Score>;
  exactCode: Record<Mode, Score> | null;
  suggestedCutoff: number | null;
  tokens: number;
  sentTokens: number;
  terms?: { semantic: RankScore; keyword: RankScore };
  passages?: { found: number; total: number };
};
export type TraceHit = { chunkId: string; filename: string; locator: string; score: number; text: string };
export type TraceEntry = { id: string; query: string; notCovered: EvalRow['notCovered']; modes: Record<Mode, TraceHit[]>; terms?: { terms: string; hits: TraceHit[] } };
export type Trace = { createdAt: string; model: string; k: number; tokens: number; questions: TraceEntry[] };
export type Verdict = { code: number; text: string; notFound: { passed: number; total: number; cutoff: number | null; source: 'threshold' | 'suggested' | null } };
export type CorpusState = Awaited<ReturnType<typeof corpusState>>;

const scoreRows = (results: ModeResult[]) => ({
  ...scoreRanks(results.map(({ rank }) => rank)),
  docRecall: results.reduce((sum, result) => sum + result.docRecall!, 0) / results.length,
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

const traceHits = (hits: Hit[]): TraceHit[] => hits.map(({ id, filename, locator, score, content }) => ({ chunkId: id, filename, locator, score, text: content }));

export const hybridSearch = async (db: Db, embedding: number[], question: string, documentIds: string[]) => {
  const options = { k: DEPTH, documentIds };
  const [semantic, keyword] = await Promise.all([semanticSections(db, embedding, options), keywordSections(db, orQuery(question), options)]);
  return { keyword, rrf: rrf([semantic, keyword], RRF_K) };
};

export const runEval = async (
  db: Db,
  embed: Embedder,
  questions: Question[],
  documents: { filename: string; sha256: string }[],
  onTrace?: (entry: TraceEntry) => void,
): Promise<EvalReport> => {
  const state = await corpusState(db);
  assertFresh(state, documents);
  const documentIds = state.map(({ id }) => id);
  const { embeddings, tokens } = await embed(
    questions.map(({ question }) => question),
    'query',
  );
  const rows: EvalRow[] = [];
  let sent = 0;
  for (const [i, item] of questions.entries()) {
    const semantic = await semanticSections(db, embeddings[i], { k: K, documentIds });
    const ranked: Record<Mode, Hit[]> = { semantic, ...(await hybridSearch(db, embeddings[i], item.question, documentIds)) };
    sent += (await wholeSections(db, semantic.slice(0, 5))).reduce((sum, { content }) => sum + estimateTokens(content), 0);
    const notCovered = 'notCovered' in item ? item.notCovered : null;
    const modes = Object.fromEntries(
      MODES.map((mode) => {
        const hits = ranked[mode].slice(0, K);
        return [mode, { rank: notCovered ? null : firstMatchRank(hits, item.expected), docRecall: notCovered ? null : docRecall(hits, item.expected), top: hits.slice(0, TOP) }];
      }),
    ) as Record<Mode, ModeResult>;
    const terms = 'keywordTerms' in item ? item.keywordTerms : undefined;
    const passages = 'passages' in item ? item.passages : undefined;
    const termHits = terms ? await keywordSections(db, terms, { k: K, documentIds }) : null;
    rows.push({
      id: item.id,
      question: item.question,
      notCovered,
      exactCode: isExactCode(item.question),
      topScore: semantic[0]?.score ?? null,
      modes,
      ...(terms && termHits ? { terms: { terms, rank: firstMatchRank(termHits, item.expected), top: termHits.slice(0, TOP) } } : {}),
      ...(passages ? { allPassages: allPassagesFound(semantic, passages) } : {}),
    });
    onTrace?.({
      id: item.id,
      query: item.question,
      notCovered,
      modes: Object.fromEntries(MODES.map((mode) => [mode, traceHits(ranked[mode].slice(0, K))])) as Record<Mode, TraceHit[]>,
      ...(terms && termHits ? { terms: { terms, hits: traceHits(termHits) } } : {}),
    });
  }
  const answerable = rows.filter(({ notCovered }) => !notCovered);
  const exact = answerable.filter(({ exactCode }) => exactCode);
  const withTerms = answerable.filter(({ terms }) => terms);
  const multi = answerable.filter(({ allPassages }) => allPassages !== undefined);
  const found = answerable.filter(({ modes }) => modes.semantic.rank !== null && modes.semantic.rank <= 5).map(({ topScore }) => topScore!);
  return {
    rows,
    scores: scoreModes(answerable),
    exactCode: exact.length ? scoreModes(exact) : null,
    suggestedCutoff: found.length ? Math.min(...found) : null,
    tokens,
    sentTokens: Math.round(sent / questions.length),
    ...(withTerms.length
      ? { terms: { semantic: scoreRanks(withTerms.map(({ modes }) => modes.semantic.rank)), keyword: scoreRanks(withTerms.map(({ terms }) => terms!.rank)) } }
      : {}),
    ...(multi.length ? { passages: { found: multi.filter(({ allPassages }) => allPassages).length, total: multi.length } } : {}),
  };
};

export const traceFileName = (date: Date) => `eval-${date.toISOString().replace(/[:.]/g, '-')}.json`;

export const writeTrace = async (trace: Trace, dir: URL = TRACE_DIR) => {
  await mkdir(dir, { recursive: true });
  const file = new URL(traceFileName(new Date(trace.createdAt)), dir);
  await writeFile(file, `${JSON.stringify(trace, null, 2)}\n`);
  return file;
};

export const verdict = ({ rows, scores: { semantic: score }, suggestedCutoff }: EvalReport, threshold: Threshold | null): Verdict => {
  const cutoff = threshold?.notFoundCutoff ?? suggestedCutoff;
  const notCovered = rows.filter((row) => row.notCovered);
  const notFound = {
    passed: cutoff === null ? 0 : notCovered.filter(({ topScore }) => notFoundPasses(topScore, cutoff)).length,
    total: notCovered.length,
    cutoff,
    source: threshold?.notFoundCutoff !== undefined ? ('threshold' as const) : cutoff === null ? null : ('suggested' as const),
  };
  if (!threshold) return { code: 0, text: 'No evals/threshold.json: reporting only.', notFound };
  const hitPass = score.hit5 * threshold.of >= threshold.hitAt5 * score.total;
  const lines = [
    `hit@5 ${score.hit5}/${score.total} ${hitPass ? 'meets' : 'is below'} the threshold ${threshold.hitAt5}/${threshold.of} (set ${threshold.date} from ${threshold.commit})`,
  ];
  let notFoundPass = true;
  if (threshold.notFoundCutoff !== undefined) {
    notFoundPass = notFound.passed * threshold.notFoundOf! >= threshold.notFoundPass! * notFound.total;
    lines.push(`not found ${notFound.passed}/${notFound.total} below ${threshold.notFoundCutoff.toFixed(3)} ${notFoundPass ? 'meets' : 'is below'} the threshold ${threshold.notFoundPass}/${threshold.notFoundOf}`);
  } else if (notFound.total) lines.push('No not-found threshold in evals/threshold.json: not-found is reported only.');
  return { code: hitPass && notFoundPass ? 0 : 1, text: lines.join('\n'), notFound };
};

const share = (n: number, total: number) => `${n}/${total} (${((n / total) * 100).toFixed(0)}%)`;
const hitText = ({ filename, locator, score }: Hit) => `${filename} · ${locator} · ${score.toFixed(3)}`;
const cutoffText = ({ cutoff, source }: Verdict['notFound']) => (cutoff === null ? 'no cutoff' : `top score < ${cutoff.toFixed(3)}, ${source} cutoff`);
const metricRows = (scores: Record<Mode, Score>) => [
  ['hit@1', ...MODES.map((mode) => share(scores[mode].hit1, scores[mode].total))],
  ['hit@3', ...MODES.map((mode) => share(scores[mode].hit3, scores[mode].total))],
  ['hit@5', ...MODES.map((mode) => share(scores[mode].hit5, scores[mode].total))],
  [`MRR (top ${K})`, ...MODES.map((mode) => scores[mode].mrr.toFixed(3))],
  ['doc recall@5', ...MODES.map((mode) => scores[mode].docRecall.toFixed(3))],
];
const header = ['Metric', 'semantic', 'keyword', `RRF k=${RRF_K}`];
const exactTitle = ({ rows }: EvalReport) => {
  const answerable = rows.filter(({ notCovered }) => !notCovered);
  return `Exact-code questions (${answerable.filter(({ exactCode }) => exactCode).length} of ${answerable.length})`;
};
const pad = (cells: string[]) => cells.map((cell, i) => cell.padEnd(i ? 12 : 14)).join(' ').trimEnd();
const rankText = ({ rank, docRecall: recall }: ModeResult) => `${rank === null ? 'miss' : `rank ${rank}`} · doc recall ${recall!.toFixed(2)}`;
const notFoundText = ({ notCovered, topScore }: EvalRow, { cutoff }: Verdict['notFound']) =>
  `not covered (${notCovered}) · top ${topScore === null ? 'none' : topScore.toFixed(3)}${cutoff === null ? '' : notFoundPasses(topScore, cutoff) ? ' · pass' : ' · fail'}`;
const extrasText = ({ terms, allPassages }: EvalRow) => [
  ...(terms ? [`keyword_search terms ${terms.rank === null ? 'miss' : `rank ${terms.rank}`}`] : []),
  ...(allPassages === undefined ? [] : [allPassages ? 'all passages in semantic top 5' : 'not all passages in semantic top 5']),
];
const outcome = (row: EvalRow, notFound: Verdict['notFound']) =>
  row.notCovered ? notFoundText(row, notFound) : [...MODES.map((mode) => `${mode} ${rankText(row.modes[mode])}`), ...extrasText(row)].join('; ');
const rankScoreText = (score: RankScore) => `hit@1 ${share(score.hit1, score.total)} · hit@5 ${share(score.hit5, score.total)} · MRR ${score.mrr.toFixed(3)}`;
const extraLines = ({ terms, passages }: EvalReport) => [
  ...(terms
    ? [
        `Questions with keyword terms (${terms.semantic.total}): semantic ${rankScoreText(terms.semantic)}`,
        `Questions with keyword terms (${terms.keyword.total}): keyword_search terms ${rankScoreText(terms.keyword)}`,
      ]
    : []),
  ...(passages ? [`All passages in semantic top 5: ${share(passages.found, passages.total)}`] : []),
];
const notFoundLine = ({ notFound }: Verdict) => (notFound.total ? [`not found      ${share(notFound.passed, notFound.total)} (${cutoffText(notFound)})`] : []);
const sentText = ({ sentTokens }: EvalReport) => `Text sent to the model by one search (top 5, whole sections): about ${sentTokens} tokens on average`;
const depthText = `Semantic as the app runs it (k=${K}); keyword and RRF from the top ${DEPTH} of each search, RRF k=${RRF_K}; ranks scored over the top ${K}. Hit@5 and not-found thresholds apply to semantic.`;

export const consoleText = (report: EvalReport, result: Verdict) =>
  [
    ...report.rows.flatMap((row) => [
      `${row.id}${row.exactCode ? ' [exact code]' : ''}   ${outcome(row, result.notFound)}`,
      ...(row.notCovered ? (['semantic'] as const) : MODES).flatMap((mode) => [`  ${mode}`, ...row.modes[mode].top.map((hit, i) => `    ${i + 1}. ${hitText(hit)}`)]),
      ...(row.terms ? [`  keyword_search ${JSON.stringify(row.terms.terms)}`, ...row.terms.top.map((hit, i) => `    ${i + 1}. ${hitText(hit)}`)] : []),
    ]),
    '',
    pad(header),
    ...metricRows(report.scores).map(pad),
    '',
    report.exactCode ? [exactTitle(report), pad(header), ...metricRows(report.exactCode).map(pad)].join('\n') : 'Exact-code questions: none in this set',
    '',
    ...(extraLines(report).length ? [...extraLines(report), ''] : []),
    ...notFoundLine(result),
    sentText(report),
    `Voyage tokens  ${report.tokens}`,
    depthText,
    result.text,
  ].join('\n');

const table = (rows: string[][]) => [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((cells) => `| ${cells.join(' | ')} |`)];

export const markdown = (report: EvalReport, result: Verdict) =>
  [
    '### Retrieval eval',
    '',
    ...table(metricRows(report.scores)),
    '',
    ...(report.exactCode ? [`#### ${exactTitle(report)}`, '', ...table(metricRows(report.exactCode))] : ['Exact-code questions: none in this set']),
    '',
    ...extraLines(report).flatMap((line) => [line, '']),
    ...(result.notFound.total ? [`Not found: ${share(result.notFound.passed, result.notFound.total)} (${cutoffText(result.notFound)})`, ''] : []),
    `${sentText(report)}.`,
    '',
    `Voyage tokens: ${report.tokens}. ${depthText}`,
    '',
    result.text.replaceAll('\n', '<br>'),
    '',
    '| Question | Result | Semantic top 3 |',
    '|---|---|---|',
    ...report.rows.map(
      (row) =>
        `| ${row.id}${row.exactCode ? ' (exact code)' : ''} | ${outcome(row, result.notFound)} | ${row.modes.semantic.top.map((hit) => hitText(hit).replaceAll('|', '\\|')).join('<br>')} |`,
    ),
    '',
  ].join('\n');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = ['DATABASE_URL', 'VOYAGE_API_KEY'].filter((name) => !process.env[name]?.trim());
  if (missing.length) {
    console.error(`${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing or empty`);
    process.exit(1);
  }
  const trace = process.argv.includes('--trace') ? ([] as TraceEntry[]) : null;
  const report = await runEval(
    postgresDb(process.env.DATABASE_URL!),
    createEmbedder({ apiKey: process.env.VOYAGE_API_KEY! }),
    await loadQuestions(),
    (await loadManifest()).documents,
    trace ? (entry) => trace.push(entry) : undefined,
  );
  const result = verdict(report, await loadThreshold());
  console.log(consoleText(report, result));
  if (trace) {
    const file = await writeTrace({ createdAt: new Date().toISOString(), model: EMBEDDING_MODEL, k: K, tokens: report.tokens, questions: trace });
    console.log(`trace written to ${fileURLToPath(file)}`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(report, result));
  process.exit(result.code);
}
