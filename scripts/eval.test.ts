import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { pgliteDb, type Db } from '../lib/db';
import type { Question } from '../lib/evals';
import { fakeEmbedder } from '../lib/fake-embedder';
import { INGEST_VERSION, ingestDocument } from '../lib/ingest';
import { makePdf } from '../lib/test-pdf';
import { assertFresh, consoleText, corpusState, loadThreshold, markdown, runEval, thresholdSchema, traceFileName, verdict, writeTrace, type EvalReport, type EvalRow, type Trace, type TraceEntry } from './eval';
import { migrate } from './migrate';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const root = fileURLToPath(new URL('..', import.meta.url));
const bytes = (text: string) => new TextEncoder().encode(text);
const words = (prefix: string) => [1, 2, 3, 4, 5].map((i) => `${prefix}${i}`).join(' ');
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const files = {
  'rules.pdf': { kind: 'pdf' as const, data: makePdf([['1.1 Scope', `Rule ${words('pa')}`], ['1.2 Rights', `Rule ${words('pb')}`], ['1.3 Fees', `Rule ${words('pc')}`]]) },
  'phases.md': { kind: 'md' as const, data: bytes(`# Transfers\n## Phases\n${words('ma')}\n\n## Quotes\n${words('mb')}`) },
  'rule.txt': { kind: 'txt' as const, data: bytes([1, 2, 3].map((n) => `§ 1005.3${n} Rule\nThe ${`${words(`t${'abc'[n - 1]}`)} `.repeat(30).trim()}`).join('\n\n')) },
};
const documents = Object.entries(files).map(([filename, { data }]) => ({ filename, sha256: sha(data) }));
const question = (id: string, text: string, ...expected: [string, string][]): Question => ({
  id,
  question: text,
  expected: expected.map(([filename, locator]) => ({ filename, locator })),
});
const notCovered = (id: string, text: string): Question => ({ id, question: text, notCovered: 'out-of-corpus', expected: [] });

let db: Db;

const seeded = async (version = INGEST_VERSION) => {
  const target = await pgliteDb();
  await migrate(target);
  for (const [filename, { kind, data }] of Object.entries(files))
    await ingestDocument(target, fakeEmbedder, { collection: 'corpus', filename, kind, data }, version);
  return target;
};

beforeAll(async () => {
  db = await seeded();
});

describe('runEval ranks a question by the matching rule of the document type', () => {
  it('uses the exact page for PDF, the heading path and its children for Markdown, and overlapping lines for text', async () => {
    const chunkLocators = await db.query<{ locator: string }>(
      "select c.locator from chunks c join documents d on d.id = c.document_id where d.filename = 'rule.txt' order by c.ord",
    );
    expect(chunkLocators.map(({ locator }) => locator)).toEqual(['lines 1–2', 'lines 4–5', 'lines 7–8']);

    const { rows } = await runEval(
      db,
      fakeEmbedder,
      [
        question('pdf-exact', `${words('pb')} pa1`, ['rules.pdf', 'p. 2']),
        question('pdf-neighbour', `${words('pb')} pa1`, ['rules.pdf', 'p. 1']),
        question('md-child-of-expected', words('ma'), ['phases.md', '§ Transfers']),
        question('md-sibling', words('ma'), ['phases.md', '§ Transfers › Quotes']),
        question('txt-overlap', words('tc'), ['rule.txt', 'lines 6–7']),
        question('txt-no-overlap', words('tc'), ['rule.txt', 'lines 1–1']),
        question('miss', words('pb'), ['rules.pdf', 'p. 99']),
      ],
      documents,
    );
    const rank = Object.fromEntries(rows.map(({ id, modes }) => [id, modes.semantic.rank]));
    expect(rank['pdf-exact']).toBe(1);
    expect(rank['pdf-neighbour']).toBe(2);
    expect(rank['md-child-of-expected']).toBe(1);
    expect(rank['md-sibling']).toBeGreaterThan(1);
    expect(rank['txt-overlap']).toBe(1);
    expect(rank['txt-no-overlap']).toBeGreaterThan(1);
    expect(rank.miss).toBeNull();
  });

  it('counts hit@1, hit@3, hit@5 and the mean reciprocal rank over the ranks it found', async () => {
    const report = await runEval(
      db,
      fakeEmbedder,
      [
        question('first', words('pb'), ['rules.pdf', 'p. 2']),
        question('second', `${words('pb')} pa1`, ['rules.pdf', 'p. 1']),
        question('miss', words('pb'), ['rules.pdf', 'p. 99']),
      ],
      documents,
    );
    expect(report.rows.map(({ modes }) => modes.semantic.rank)).toEqual([1, 2, null]);
    expect(report.scores.semantic).toEqual({ total: 3, hit1: 1, hit3: 2, hit5: 2, mrr: 0.5, docRecall: 1 });
  });

  it('scores document recall@5 over the answerable questions and leaves not-covered questions out of hit@k and MRR', async () => {
    const report = await runEval(
      db,
      fakeEmbedder,
      [
        question('one-doc', words('pb'), ['rules.pdf', 'p. 2']),
        question('two-docs', words('pb'), ['rules.pdf', 'p. 2'], ['ghost.md', '§ Nowhere']),
        notCovered('outside', words('zz')),
      ],
      documents,
    );
    const outside = report.rows.find(({ id }) => id === 'outside')!;
    for (const mode of ['semantic', 'keyword', 'rrf'] as const) expect(outside.modes[mode]).toMatchObject({ rank: null, docRecall: null });
    expect(outside.notCovered).toBe('out-of-corpus');
    expect(outside.topScore).toBe(outside.modes.semantic.top[0].score);
    expect(report.rows.map(({ modes }) => modes.semantic.docRecall)).toEqual([1, 0.5, null]);
    expect(report.scores.semantic).toEqual({ total: 2, hit1: 2, hit3: 2, hit5: 2, mrr: 1, docRecall: 0.75 });
    expect(report.scores.keyword.total).toBe(2);
    expect(report.scores.rrf.total).toBe(2);
  });

  it('suggests the lowest top score among answerable questions found in the top 5 as the not-found cutoff', async () => {
    const report = await runEval(
      db,
      fakeEmbedder,
      [question('exact', words('pb'), ['rules.pdf', 'p. 2']), question('mixed', `${words('pb')} pa1`, ['rules.pdf', 'p. 1']), question('miss', words('ma'), ['rules.pdf', 'p. 99'])],
      documents,
    );
    const [exact, mixed] = report.rows;
    expect(report.suggestedCutoff).toBe(Math.min(exact.topScore!, mixed.topScore!));
    expect(report.suggestedCutoff).toBeLessThan(1);
  });

  it('embeds all questions in one query call, returns the top 3 hits with scores, and reports the tokens used', async () => {
    const embed = vi.fn(fakeEmbedder);
    const report = await runEval(db, embed, [question('a', words('pa'), ['rules.pdf', 'p. 1']), question('b', words('pb'), ['rules.pdf', 'p. 2'])], documents);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith([words('pa'), words('pb')], 'query');
    expect(report.tokens).toBe(Math.ceil(words('pa').length / 4) + Math.ceil(words('pb').length / 4));
    expect(report.rows[0].modes.semantic.top).toHaveLength(3);
    expect(report.rows[0].modes.semantic.top[0]).toMatchObject({ filename: 'rules.pdf', locator: 'p. 1' });
    expect(report.rows[0].modes.semantic.top[0].score).toBeGreaterThan(report.rows[0].modes.semantic.top[1].score);
  });
});

describe('runEval scores keyword search and RRF beside semantic search', () => {
  it('ranks each question in all three modes and gives each mode its own scores', async () => {
    const report = await runEval(db, fakeEmbedder, [question('kw', words('ma'), ['phases.md', '§ Transfers › Phases'])], documents);
    const { modes } = report.rows[0];
    expect(modes.semantic.rank).toBe(1);
    expect(modes.keyword.rank).toBe(1);
    expect(modes.keyword.top[0]).toMatchObject({ filename: 'phases.md', locator: '§ Transfers › Phases' });
    expect(modes.rrf.rank).toBe(1);
    expect(modes.rrf.top[0].score).toBeCloseTo(2 / 61, 10);
    expect(Object.keys(report.scores)).toEqual(['semantic', 'keyword', 'rrf']);
    expect(report.scores.keyword).toMatchObject({ total: 1, hit1: 1, mrr: 1, docRecall: 1 });
  });

  it('counts a miss for keyword search when no chunk holds the words, while semantic and RRF still rank', async () => {
    const report = await runEval(db, fakeEmbedder, [question('none', 'zzzz qqqq', ['rules.pdf', 'p. 1'])], documents);
    expect(report.rows[0].modes.keyword).toEqual({ rank: null, docRecall: 0, top: [] });
    expect(report.rows[0].modes.rrf.top.map(({ id }) => id)).toEqual(report.rows[0].modes.semantic.top.map(({ id }) => id));
  });

  it('scores the answerable exact-code questions on their own, and leaves the breakdown out when there are none', async () => {
    const asks = [
      question('plain', words('pb'), ['rules.pdf', 'p. 2']),
      question('code', `§ 1005.33 ${words('ma')}`, ['phases.md', '§ Transfers › Phases']),
      notCovered('code-outside', '§ 1005.11 zz1'),
    ];
    const report = await runEval(db, fakeEmbedder, asks, documents);
    expect(report.rows.map(({ exactCode }) => exactCode)).toEqual([false, true, true]);
    expect(report.exactCode?.semantic.total).toBe(1);
    expect((await runEval(db, fakeEmbedder, asks.slice(0, 1), documents)).exactCode).toBeNull();
  });
});

describe('exact-term and multi-passage checks', () => {
  it("ranks keyword_search with a question's keyword terms, and scores semantic and those terms over those questions only", async () => {
    const report = await runEval(
      db,
      fakeEmbedder,
      [
        { ...question('exact', `${words('pb')} pa1`, ['rules.pdf', 'p. 1']), keywordTerms: 'pa1' },
        { ...question('exact-miss', words('pb'), ['rules.pdf', 'p. 2']), keywordTerms: 'nothingmatches' },
        question('plain', words('pc'), ['rules.pdf', 'p. 3']),
      ],
      documents,
    );
    const [exact, miss, plain] = report.rows;
    expect(exact.terms).toMatchObject({ terms: 'pa1', rank: 1 });
    expect(exact.terms!.top[0]).toMatchObject({ filename: 'rules.pdf', locator: 'p. 1' });
    expect(exact.modes.semantic.rank).toBe(2);
    expect(miss.terms).toEqual({ terms: 'nothingmatches', rank: null, top: [] });
    expect(plain).not.toHaveProperty('terms');
    expect(report.terms).toEqual({ semantic: { total: 2, hit1: 1, hit3: 2, hit5: 2, mrr: 0.75 }, keyword: { total: 2, hit1: 1, hit3: 1, hit5: 1, mrr: 0.5 } });
    expect(report.scores.semantic.total).toBe(3);
  });

  it('marks a question with passages as found only when every passage is in the semantic top 5', async () => {
    const report = await runEval(
      db,
      fakeEmbedder,
      [
        { ...question('both', `${words('pb')} ma1`, ['rules.pdf', 'p. 2'], ['phases.md', '§ Transfers › Phases']), passages: [[{ filename: 'rules.pdf', locator: 'p. 2' }], [{ filename: 'phases.md', locator: '§ Transfers › Phases' }]] },
        { ...question('one-missing', words('pb'), ['rules.pdf', 'p. 2'], ['rules.pdf', 'p. 99']), passages: [[{ filename: 'rules.pdf', locator: 'p. 2' }], [{ filename: 'rules.pdf', locator: 'p. 99' }]] },
        question('plain', words('pc'), ['rules.pdf', 'p. 3']),
      ],
      documents,
    );
    expect(report.rows.map(({ allPassages }) => allPassages)).toEqual([true, false, undefined]);
    expect(report.passages).toEqual({ found: 1, total: 2 });
  });

  it('leaves the keyword-terms and passages summaries out when no question asks for them', async () => {
    const report = await runEval(db, fakeEmbedder, [question('plain', words('pc'), ['rules.pdf', 'p. 3'])], documents);
    expect(report).not.toHaveProperty('terms');
    expect(report).not.toHaveProperty('passages');
  });
});

describe('the trace', () => {
  it('hands one entry per question to onTrace, in order, with the top 10 hits of each mode and of the keyword terms, with chunk text', async () => {
    const entries: TraceEntry[] = [];
    const report = await runEval(
      db,
      fakeEmbedder,
      [{ ...question('exact', words('pa'), ['rules.pdf', 'p. 1']), keywordTerms: 'pa1' }, notCovered('outside', words('zz'))],
      documents,
      (entry) => entries.push(entry),
    );
    expect(entries.map(({ id, query, notCovered: kind }) => [id, query, kind])).toEqual([
      ['exact', words('pa'), null],
      ['outside', words('zz'), 'out-of-corpus'],
    ]);
    const [exact, outside] = entries;
    expect(exact.modes.semantic.length).toBeGreaterThan(3);
    expect(exact.modes.semantic.length).toBeLessThanOrEqual(10);
    expect(exact.modes.semantic[0]).toEqual({ chunkId: expect.stringMatching(/^\d+$/), filename: 'rules.pdf', locator: 'p. 1', score: report.rows[0].topScore, text: `1.1 Scope\nRule ${words('pa')}` });
    expect(exact.modes.keyword[0]).toMatchObject({ filename: 'rules.pdf', locator: 'p. 1', text: `1.1 Scope\nRule ${words('pa')}` });
    expect(exact.modes.rrf[0]).toMatchObject({ filename: 'rules.pdf', locator: 'p. 1' });
    expect(exact.terms!.terms).toBe('pa1');
    expect(exact.terms!.hits[0]).toMatchObject({ filename: 'rules.pdf', locator: 'p. 1', text: `1.1 Scope\nRule ${words('pa')}` });
    expect(outside).not.toHaveProperty('terms');
    const chunkIds = await db.query<{ id: string }>('select id::text as id from chunks');
    expect(chunkIds.map(({ id }) => id)).toEqual(expect.arrayContaining(exact.modes.semantic.map(({ chunkId }) => chunkId)));
  });

  it('runs without a trace callback', async () => {
    await expect(runEval(db, fakeEmbedder, [question('a', words('pa'), ['rules.pdf', 'p. 1'])], documents)).resolves.toBeDefined();
  });

  it('names the file after the run time with no colons or dots before .json', () => {
    expect(traceFileName(new Date('2026-12-01T11:38:39.123Z'))).toBe('eval-2026-12-01T11-38-39-123Z.json');
  });

  it('writes the trace as JSON into the directory, creating it, and returns the file', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'eval-trace-'));
    try {
      const dir = pathToFileURL(join(parent, 'traces', 'nested') + '/');
      const trace: Trace = {
        createdAt: '2026-12-01T11:38:39.123Z',
        model: 'voyage-4',
        k: 10,
        tokens: 7,
        questions: [{ id: 'a', query: 'q', notCovered: null, modes: { semantic: [{ chunkId: '1', filename: 'a.pdf', locator: 'p. 1', score: 0.5, text: 'x' }], keyword: [], rrf: [] } }],
      };
      const file = await writeTrace(trace, dir);
      expect(fileURLToPath(file)).toBe(join(parent, 'traces', 'nested', 'eval-2026-12-01T11-38-39-123Z.json'));
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(trace);
      expect(await readdir(fileURLToPath(dir))).toEqual(['eval-2026-12-01T11-38-39-123Z.json']);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('is git-ignored', () => {
    const result = spawnSync('git', ['check-ignore', '-q', 'evals/traces/eval-2026-12-01T11-38-39-123Z.json'], { cwd: root });
    expect(result.status).toBe(0);
  });
});

describe('the stale-data check', () => {
  const ask = [question('a', words('pa'), ['rules.pdf', 'p. 1'])];

  it('passes when every manifest document is in the database at the current version with the manifest hash', async () => {
    await expect(runEval(db, fakeEmbedder, ask, documents)).resolves.toBeTruthy();
  });

  it('stops, naming the document, when a manifest document is missing, and never calls the embedder', async () => {
    const embed = vi.fn(fakeEmbedder);
    await expect(runEval(db, embed, ask, [...documents, { filename: 'ghost.md', sha256: 'a'.repeat(64) }])).rejects.toThrow(/ghost\.md: not in the database/);
    expect(embed).not.toHaveBeenCalled();
  });

  it('stops when a document has a different hash from the manifest', async () => {
    const changed = documents.map((entry) => (entry.filename === 'phases.md' ? { ...entry, sha256: 'b'.repeat(64) } : entry));
    await expect(runEval(db, fakeEmbedder, ask, changed)).rejects.toThrow(/phases\.md: sha256/);
  });

  it('stops when a document was ingested at an older version', async () => {
    const old = await seeded(INGEST_VERSION - 1);
    await expect(runEval(old, fakeEmbedder, ask, documents)).rejects.toThrow(new RegExp(`ingest version ${INGEST_VERSION - 1}, expected ${INGEST_VERSION}`));
  });

  it('lists every mismatch at once', async () => {
    const state = await corpusState(db);
    expect(() =>
      assertFresh(state, [
        { filename: 'x.md', sha256: 'c'.repeat(64) },
        { filename: 'y.md', sha256: 'd'.repeat(64) },
      ]),
    ).toThrow(/x\.md[\s\S]*y\.md/);
  });

  it('reads the corpus collection only', async () => {
    const own = await seeded();
    await ingestDocument(own, fakeEmbedder, { collection: 'upload:abc', filename: 'mine.md', kind: 'md', data: bytes('# Mine\nprivate text') });
    expect((await corpusState(own)).map(({ filename }) => filename)).toEqual(['phases.md', 'rule.txt', 'rules.pdf']);
  });
});

describe('the threshold exit code', () => {
  const report = (hit5: number, total: number, rows: EvalRow[] = [], suggestedCutoff: number | null = null) =>
    ({ rows, scores: { semantic: score(hit5, total), keyword: score(total, total), rrf: score(total, total) }, exactCode: null, suggestedCutoff, tokens: 0, sentTokens: 0 }) satisfies EvalReport;
  const score = (hit5: number, total: number) => ({ total, hit1: 0, hit3: 0, hit5, mrr: 0, docRecall: 0 });
  const empty = { rank: null, docRecall: null, top: [] };
  const outside = (id: string, topScore: number | null): EvalRow => ({ id, question: id, notCovered: 'out-of-corpus', exactCode: false, topScore, modes: { semantic: empty, keyword: empty, rrf: empty } });
  const threshold = { hitAt5: 11, of: 14, date: '2026-10-13', commit: 'abc1234' };

  it('exits 0 and only reports when there is no threshold file', () => {
    expect(verdict(report(0, 14), null)).toEqual({ code: 0, text: 'No evals/threshold.json: reporting only.', notFound: { passed: 0, total: 0, cutoff: null, source: null } });
  });

  it('exits 0 at or above the threshold and 1 below it', () => {
    expect(verdict(report(11, 14), threshold).code).toBe(0);
    expect(verdict(report(14, 14), threshold).code).toBe(0);
    expect(verdict(report(10, 14), threshold).code).toBe(1);
    expect(verdict(report(0, 14), threshold).code).toBe(1);
  });

  it('compares fractions, so a longer question set is held to the same rate', () => {
    expect(verdict(report(12, 15), threshold).code).toBe(0);
    expect(verdict(report(11, 15), threshold).code).toBe(1);
  });

  it('says what it compared and where the threshold came from', () => {
    expect(verdict(report(10, 14), threshold).text).toBe('hit@5 10/14 is below the threshold 11/14 (set 2026-10-13 from abc1234)');
  });

  it('counts not-covered questions against the suggested cutoff and only reports them when the threshold has no not-found fields', () => {
    const result = verdict(report(14, 14, [outside('low', 0.3), outside('high', 0.6), outside('empty', null)], 0.5), threshold);
    expect(result.notFound).toEqual({ passed: 2, total: 3, cutoff: 0.5, source: 'suggested' });
    expect(result.code).toBe(0);
    expect(result.text).toContain('No not-found threshold in evals/threshold.json: not-found is reported only.');
  });

  it('uses the threshold cutoff over the suggested one and fails below the not-found pass rate', () => {
    const rows = [outside('a', 0.3), outside('b', 0.45), outside('c', 0.6), outside('d', 0.7)];
    const strict = { ...threshold, notFoundCutoff: 0.5, notFoundPass: 3, notFoundOf: 4 };
    const result = verdict(report(14, 14, rows, 0.65), strict);
    expect(result.notFound).toEqual({ passed: 2, total: 4, cutoff: 0.5, source: 'threshold' });
    expect(result.code).toBe(1);
    expect(result.text.split('\n')[1]).toBe('not found 2/4 below 0.500 is below the threshold 3/4');
    expect(verdict(report(14, 14, rows, 0.65), { ...strict, notFoundPass: 2 }).code).toBe(0);
    expect(verdict(report(10, 14, rows, 0.65), { ...strict, notFoundPass: 2 }).code).toBe(1);
  });
});

describe('the threshold schema', () => {
  const base = { hitAt5: 11, of: 14, date: '2026-10-13', commit: 'abc1234' };

  it('takes the three not-found fields together or not at all', () => {
    expect(thresholdSchema.safeParse(base).success).toBe(true);
    expect(thresholdSchema.safeParse({ ...base, notFoundCutoff: 0.4, notFoundPass: 3, notFoundOf: 10 }).success).toBe(true);
    expect(thresholdSchema.safeParse({ ...base, notFoundCutoff: 0.4 }).success).toBe(false);
    expect(thresholdSchema.safeParse({ ...base, notFoundCutoff: 0.4, notFoundPass: 11, notFoundOf: 10 }).success).toBe(false);
  });
});

describe('the committed threshold file', () => {
  it('holds a count out of the question set size, the date and the full commit of the first honest run', async () => {
    const threshold = await loadThreshold();
    expect(threshold).toMatchObject({ hitAt5: expect.any(Number), of: expect.any(Number), date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    expect(threshold!.hitAt5).toBeLessThanOrEqual(threshold!.of);
    if (threshold!.notFoundCutoff !== undefined) expect(threshold!.notFoundPass).toBeLessThanOrEqual(threshold!.notFoundOf!);
  });
});

describe('the report', () => {
  const hit = { id: '1', documentId: 'd', filename: 'a.pdf', locator: 'p. 1', content: 'x', section: null, parent: null, score: 0.5 };
  const result = (rank: number | null, top = rank ? [hit] : []) => ({ rank, docRecall: rank ? 1 : 0, top });
  const none = { rank: null, docRecall: null, top: [hit] };
  const score = (hit1: number, mrr: number, docRecall: number, total = 2) => ({ total, hit1, hit3: hit1, hit5: hit1, mrr, docRecall });
  const report: EvalReport = {
    rows: [
      { id: 'one', question: 'q1', notCovered: null, exactCode: false, topScore: 0.5, modes: { semantic: result(1), keyword: result(null), rrf: result(2, [hit, hit]) } },
      { id: 'two', question: '§ 1005.33', notCovered: null, exactCode: true, topScore: null, modes: { semantic: result(null), keyword: result(1), rrf: result(1) } },
      { id: 'three', question: 'q3', notCovered: 'near-miss', exactCode: false, topScore: 0.5, modes: { semantic: none, keyword: none, rrf: none } },
    ],
    scores: { semantic: score(1, 0.5, 0.5), keyword: score(1, 0.5, 0.5), rrf: score(1, 0.75, 1) },
    exactCode: { semantic: score(0, 0, 0, 1), keyword: score(1, 1, 1, 1), rrf: score(1, 1, 1, 1) },
    suggestedCutoff: 0.5,
    tokens: 42,
    sentTokens: 900,
  };
  const verdictResult = { code: 0, text: 'verdict line\nsecond line', notFound: { passed: 0, total: 1, cutoff: 0.5, source: 'suggested' as const } };

  it('prints each mode rank with its doc recall, each not-covered result, a metric table per mode, the exact-code table and the Voyage tokens', () => {
    const text = consoleText(report, verdictResult);
    expect(text).toContain('one   semantic rank 1 · doc recall 1.00; keyword miss · doc recall 0.00; rrf rank 2 · doc recall 1.00');
    expect(text).toContain('two [exact code]   semantic miss · doc recall 0.00; keyword rank 1 · doc recall 1.00; rrf rank 1 · doc recall 1.00');
    expect(text).toContain('three   not covered (near-miss) · top 0.500 · fail');
    expect(text).toContain('a.pdf · p. 1 · 0.500');
    expect(text).toMatch(/Metric\s+semantic\s+keyword\s+RRF k=60/);
    expect(text).toMatch(/hit@1\s+1\/2 \(50%\)\s+1\/2 \(50%\)\s+1\/2 \(50%\)/);
    expect(text).toMatch(/MRR \(top 10\)\s+0\.500\s+0\.500\s+0\.750/);
    expect(text).toMatch(/doc recall@5\s+0\.500\s+0\.500\s+1\.000/);
    expect(text).toContain('Exact-code questions (1 of 2)');
    expect(text).toMatch(/hit@1\s+0\/1 \(0%\)\s+1\/1 \(100%\)\s+1\/1 \(100%\)/);
    expect(text).toMatch(/not found\s+0\/1 \(0%\) \(top score < 0\.500, suggested cutoff\)/);
    expect(text).toMatch(/Voyage tokens\s+42/);
    expect(text).toContain('about 900 tokens on average');
    expect(text.endsWith('verdict line\nsecond line')).toBe(true);
  });

  it('prints the keyword-terms rank and hits, the passages result and their summary lines when present', () => {
    const extended: EvalReport = {
      ...report,
      rows: [{ ...report.rows[0], terms: { terms: '"durable medium"', rank: 2, top: [hit] }, allPassages: false }, ...report.rows.slice(1)],
      terms: { semantic: { total: 1, hit1: 1, hit3: 1, hit5: 1, mrr: 1 }, keyword: { total: 1, hit1: 0, hit3: 1, hit5: 1, mrr: 0.5 } },
      passages: { found: 0, total: 1 },
    };
    const text = consoleText(extended, verdictResult);
    expect(text).toContain('rrf rank 2 · doc recall 1.00; keyword_search terms rank 2; not all passages in semantic top 5');
    expect(text).toContain('  keyword_search "\\"durable medium\\""\n    1. a.pdf · p. 1 · 0.500');
    expect(text).toContain('Questions with keyword terms (1): semantic hit@1 1/1 (100%) · hit@5 1/1 (100%) · MRR 1.000');
    expect(text).toContain('Questions with keyword terms (1): keyword_search terms hit@1 0/1 (0%) · hit@5 1/1 (100%) · MRR 0.500');
    expect(text).toContain('All passages in semantic top 5: 0/1 (0%)');
    const table = markdown(extended, verdictResult);
    expect(table).toContain('Questions with keyword terms (1): keyword_search terms hit@1 0/1 (0%) · hit@5 1/1 (100%) · MRR 0.500');
    expect(table).toContain('All passages in semantic top 5: 0/1 (0%)');
    expect(table).toContain('keyword_search terms rank 2; not all passages in semantic top 5 |');
    expect(consoleText(report, verdictResult)).not.toMatch(/keyword terms|keyword_search|passages/);
  });

  it('prints only the semantic hits under a not-covered question', () => {
    const lines = consoleText(report, verdictResult).split('\n');
    const at = lines.findIndex((line) => line.startsWith('three'));
    expect(lines.slice(at + 1, at + 4)).toEqual(['  semantic', '    1. a.pdf · p. 1 · 0.500', '']);
  });

  it('leaves the not-found line out when there are no not-covered questions, and says so when there are no exact-code questions', () => {
    const text = consoleText({ ...report, rows: report.rows.slice(0, 2), exactCode: null }, { ...verdictResult, notFound: { passed: 0, total: 0, cutoff: 0.5, source: 'suggested' } });
    expect(text).not.toContain('not found');
    expect(text).toContain('Exact-code questions: none in this set');
  });

  it('writes the same figures as Markdown tables', () => {
    const text = markdown(report, verdictResult);
    expect(text).toContain('| Metric | semantic | keyword | RRF k=60 |');
    expect(text).toContain('| hit@5 | 1/2 (50%) | 1/2 (50%) | 1/2 (50%) |');
    expect(text).toContain('| MRR (top 10) | 0.500 | 0.500 | 0.750 |');
    expect(text).toContain('| doc recall@5 | 0.500 | 0.500 | 1.000 |');
    expect(text).toContain('#### Exact-code questions (1 of 2)');
    expect(text).toContain('Not found: 0/1 (0%) (top score < 0.500, suggested cutoff)');
    expect(text).toContain('Voyage tokens: 42.');
    expect(text).toContain('verdict line<br>second line');
    expect(text).toContain('| one | semantic rank 1 · doc recall 1.00; keyword miss · doc recall 0.00; rrf rank 2 · doc recall 1.00 | a.pdf · p. 1 · 0.500 |');
    expect(text).toContain('| two (exact code) | semantic miss · doc recall 0.00; keyword rank 1 · doc recall 1.00; rrf rank 1 · doc recall 1.00 |  |');
    expect(text).toContain('| three | not covered (near-miss) · top 0.500 · fail | a.pdf · p. 1 · 0.500 |');
  });
});

describe('npm run eval with a missing variable', () => {
  const run = (env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'scripts/eval.ts'], {
      cwd: root,
      env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    });

  it('exits non-zero and names both variables when neither is set', () => {
    const result = run({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL and VOYAGE_API_KEY are missing or empty');
  });

  it('exits non-zero and names only the empty variable', () => {
    const result = run({ DATABASE_URL: 'postgres://user:pw@localhost:1/db', VOYAGE_API_KEY: '' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('VOYAGE_API_KEY is missing or empty');
    expect(result.stderr).not.toContain('DATABASE_URL');
  });
});
