import { appendFileSync, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadManifest } from '../lib/corpus';
import { postgresDb, type Db } from '../lib/db';
import { createEmbedder, EMBEDDING_MODEL, type Embedder } from '../lib/embed';
import { allPassagesFound, docRecall, firstMatchRank, loadQuestions, notFoundPasses, scoreRanks, type Question } from '../lib/evals';
import { INGEST_VERSION } from '../lib/ingest';
import { keywordSearch, semanticSearch, type Hit } from '../lib/search';

const K = 10;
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

export type Threshold = z.infer<typeof thresholdSchema>;
export type EvalRow = {
  id: string;
  question: string;
  notCovered: 'near-miss' | 'out-of-corpus' | null;
  rank: number | null;
  docRecall: number | null;
  topScore: number | null;
  top: Hit[];
  keyword?: { terms: string; rank: number | null; top: Hit[] };
  allPassages?: boolean;
};
type Score = ReturnType<typeof scoreRanks>;
export type EvalReport = {
  rows: EvalRow[];
  score: Score;
  docRecall5: number;
  suggestedCutoff: number | null;
  tokens: number;
  keyword?: { semantic: Score; keyword: Score };
  passages?: { found: number; total: number };
};
export type TraceHit = { chunkId: string; filename: string; locator: string; score: number; text: string };
export type TraceEntry = { id: string; query: string; notCovered: EvalRow['notCovered']; semantic: TraceHit[]; keyword?: { terms: string; hits: TraceHit[] } };
export type Trace = { createdAt: string; model: string; k: number; tokens: number; questions: TraceEntry[] };
export type Verdict = { code: number; text: string; notFound: { passed: number; total: number; cutoff: number | null; source: 'threshold' | 'suggested' | null } };
export type CorpusState = Awaited<ReturnType<typeof corpusState>>;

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
  for (const [i, item] of questions.entries()) {
    const hits = await semanticSearch(db, embeddings[i], { k: K, documentIds });
    const notCovered = 'notCovered' in item ? item.notCovered : null;
    const terms = 'keywordTerms' in item ? item.keywordTerms : undefined;
    const passages = 'passages' in item ? item.passages : undefined;
    const keywordHits = terms ? await keywordSearch(db, terms, { k: K, documentIds }) : null;
    rows.push({
      id: item.id,
      question: item.question,
      notCovered,
      rank: notCovered ? null : firstMatchRank(hits, item.expected),
      docRecall: notCovered ? null : docRecall(hits, item.expected),
      topScore: hits[0]?.score ?? null,
      top: hits.slice(0, 3),
      ...(terms && keywordHits ? { keyword: { terms, rank: firstMatchRank(keywordHits, item.expected), top: keywordHits.slice(0, 3) } } : {}),
      ...(passages ? { allPassages: allPassagesFound(hits, passages) } : {}),
    });
    onTrace?.({
      id: item.id,
      query: item.question,
      notCovered,
      semantic: traceHits(hits),
      ...(terms && keywordHits ? { keyword: { terms, hits: traceHits(keywordHits) } } : {}),
    });
  }
  const answerable = rows.filter(({ notCovered }) => !notCovered);
  const found = answerable.filter(({ rank }) => rank !== null && rank <= 5).map(({ topScore }) => topScore!);
  const exact = answerable.filter(({ keyword }) => keyword);
  const multi = answerable.filter(({ allPassages }) => allPassages !== undefined);
  return {
    rows,
    score: scoreRanks(answerable.map(({ rank }) => rank)),
    docRecall5: answerable.reduce((sum, row) => sum + row.docRecall!, 0) / answerable.length,
    suggestedCutoff: found.length ? Math.min(...found) : null,
    tokens,
    ...(exact.length ? { keyword: { semantic: scoreRanks(exact.map(({ rank }) => rank)), keyword: scoreRanks(exact.map(({ keyword }) => keyword!.rank)) } } : {}),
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

export const verdict = ({ rows, score, suggestedCutoff }: EvalReport, threshold: Threshold | null): Verdict => {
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
const metricRows = ({ score, docRecall5, tokens, keyword, passages }: EvalReport, { notFound }: Verdict) => [
  ['hit@1', share(score.hit1, score.total)],
  ['hit@3', share(score.hit3, score.total)],
  ['hit@5', share(score.hit5, score.total)],
  [`MRR (top ${K})`, score.mrr.toFixed(3)],
  ['doc recall@5', docRecall5.toFixed(3)],
  ...(notFound.total ? [['not found', `${share(notFound.passed, notFound.total)} (${cutoffText(notFound)})`]] : []),
  ...(keyword
    ? [
        ['exact-term, semantic', `hit@5 ${share(keyword.semantic.hit5, keyword.semantic.total)} · MRR ${keyword.semantic.mrr.toFixed(3)}`],
        ['exact-term, keyword', `hit@5 ${share(keyword.keyword.hit5, keyword.keyword.total)} · MRR ${keyword.keyword.mrr.toFixed(3)}`],
      ]
    : []),
  ...(passages ? [['all passages@5', share(passages.found, passages.total)]] : []),
  ['Voyage tokens', String(tokens)],
];
const outcome = ({ notCovered, rank, docRecall: recall, topScore, keyword, allPassages }: EvalRow, { cutoff }: Verdict['notFound']) =>
  notCovered
    ? `not covered (${notCovered}) · top ${topScore === null ? 'none' : topScore.toFixed(3)}${cutoff === null ? '' : notFoundPasses(topScore, cutoff) ? ' · pass' : ' · fail'}`
    : [
        `${rank === null ? 'miss' : `rank ${rank}`} · doc recall ${recall!.toFixed(2)}`,
        ...(keyword ? [`keyword ${keyword.rank === null ? 'miss' : `rank ${keyword.rank}`}`] : []),
        ...(allPassages === undefined ? [] : [allPassages ? 'all passages in top 5' : 'not all passages in top 5']),
      ].join(' · ');

export const consoleText = (report: EvalReport, result: Verdict) =>
  [
    ...report.rows.flatMap((row) => [
      `${row.id.padEnd(32)} ${outcome(row, result.notFound)}`,
      ...row.top.map((hit, i) => `    ${i + 1}. ${hitText(hit)}`),
      ...(row.keyword ? [`    keyword_search ${JSON.stringify(row.keyword.terms)}:`, ...row.keyword.top.map((hit, i) => `    ${i + 1}. ${hitText(hit)}`)] : []),
    ]),
    '',
    ...metricRows(report, result).map(([name, value]) => `${name.padEnd(21)} ${value}`),
    result.text,
  ].join('\n');

export const markdown = (report: EvalReport, result: Verdict) =>
  [
    '### Retrieval eval',
    '',
    '| Metric | Value |',
    '|---|---|',
    ...metricRows(report, result).map(([name, value]) => `| ${name} | ${value} |`),
    '',
    result.text.replaceAll('\n', '<br>'),
    '',
    '| Question | Result | Top 3 |',
    '|---|---|---|',
    ...report.rows.map((row) => `| ${row.id} | ${outcome(row, result.notFound)} | ${row.top.map((hit) => hitText(hit).replaceAll('|', '\\|')).join('<br>')} |`),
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
