import { beforeAll, describe, expect, it } from 'vitest';
import { loadManifest, readCorpusFile } from './corpus';
import { readFile } from 'node:fs/promises';
import { allPassagesFound, docRecall, firstMatchRank, isExactCode, loadQuestions, notFoundPasses, pairMatches, questionsSchema, rrf, scoreRanks, type Pair, type Question } from './evals';
import { chunkParts } from './ingest/chunk';
import { extract } from './ingest/extract';

const GUIDE = 'cfpb_remittance-transfers_small-entity-compliance-guide.pdf';
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const pair = (filename: string, locator: string): Pair => ({ filename, locator });

describe('matching rules', () => {
  it('matches a PDF page exactly', () => {
    expect(pairMatches(pair('a.pdf', 'p. 10'), pair('a.pdf', 'p. 10'))).toBe(true);
    expect(pairMatches(pair('a.pdf', 'p. 100'), pair('a.pdf', 'p. 10'))).toBe(false);
    expect(pairMatches(pair('a.pdf', 'p. 1'), pair('a.pdf', 'p. 10'))).toBe(false);
    expect(pairMatches(pair('b.pdf', 'p. 10'), pair('a.pdf', 'p. 10'))).toBe(false);
  });

  it('matches a Markdown heading path that equals the expected one or sits under it', () => {
    const expected = pair('a.md', '§ A › B');
    expect(pairMatches(pair('a.md', '§ A › B'), expected)).toBe(true);
    expect(pairMatches(pair('a.md', '§ A › B › C › D'), expected)).toBe(true);
    expect(pairMatches(pair('a.md', '§ A › BC'), expected)).toBe(false);
    expect(pairMatches(pair('a.md', '§ A'), expected)).toBe(false);
    expect(pairMatches(pair('b.md', '§ A › B'), expected)).toBe(false);
  });

  it('matches a text chunk whose line range overlaps the expected range', () => {
    const expected = pair('a.txt', 'lines 21–33');
    expect(pairMatches(pair('a.txt', 'lines 21–33'), expected)).toBe(true);
    expect(pairMatches(pair('a.txt', 'lines 33–45'), expected)).toBe(true);
    expect(pairMatches(pair('a.txt', 'lines 5–21'), expected)).toBe(true);
    expect(pairMatches(pair('a.txt', 'lines 25–26'), expected)).toBe(true);
    expect(pairMatches(pair('a.txt', 'lines 1–20'), expected)).toBe(false);
    expect(pairMatches(pair('a.txt', 'lines 34–50'), expected)).toBe(false);
    expect(pairMatches(pair('a.txt', 'p. 25'), expected)).toBe(false);
  });
});

describe('rank and score arithmetic', () => {
  it('ranks the first matching hit from 1, or null for a miss', () => {
    const hits = [pair('a.pdf', 'p. 1'), pair('a.pdf', 'p. 2'), pair('a.pdf', 'p. 3')];
    expect(firstMatchRank(hits, [pair('a.pdf', 'p. 3'), pair('a.pdf', 'p. 2')])).toBe(2);
    expect(firstMatchRank(hits, [pair('a.pdf', 'p. 9')])).toBeNull();
  });

  it('counts hits at 1, 3 and 5 and averages reciprocal ranks, with a miss as 0', () => {
    expect(scoreRanks([1, 3, null, 5, 10])).toEqual({ total: 5, hit1: 1, hit3: 2, hit5: 3, mrr: (1 + 1 / 3 + 0 + 1 / 5 + 1 / 10) / 5 });
  });
});

describe('the question schema', () => {
  const base = { id: 'q', question: 'Why?' };

  it('needs at least one expected pair on an answerable question', () => {
    expect(questionsSchema.safeParse([{ ...base, expected: [pair('a.pdf', 'p. 1')] }]).success).toBe(true);
    expect(questionsSchema.safeParse([{ ...base, expected: [] }]).success).toBe(false);
  });

  it('needs an empty expected list on a not-covered question, and only the two kinds', () => {
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'near-miss', expected: [] }]).success).toBe(true);
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'out-of-corpus', expected: [] }]).success).toBe(true);
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'near-miss', expected: [pair('a.pdf', 'p. 1')] }]).success).toBe(false);
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'maybe', expected: [] }]).success).toBe(false);
  });

  it('rejects unknown fields', () => {
    expect(questionsSchema.safeParse([{ ...base, expected: [pair('a.pdf', 'p. 1')], answer: 'x' }]).success).toBe(false);
  });

  it('takes optional keyword terms of 1 to 200 characters on an answerable question only', () => {
    const expected = [pair('a.pdf', 'p. 1')];
    expect(questionsSchema.safeParse([{ ...base, expected, keywordTerms: '§ 1005.33(c)' }]).success).toBe(true);
    expect(questionsSchema.safeParse([{ ...base, expected, keywordTerms: '' }]).success).toBe(false);
    expect(questionsSchema.safeParse([{ ...base, expected, keywordTerms: 'x'.repeat(201) }]).success).toBe(false);
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'near-miss', expected: [], keywordTerms: 'x' }]).success).toBe(false);
  });

  it('takes two or more passage groups whose pairs are all expected pairs', () => {
    const expected = [pair('a.pdf', 'p. 1'), pair('a.pdf', 'p. 2')];
    expect(questionsSchema.safeParse([{ ...base, expected, passages: [[pair('a.pdf', 'p. 1')], [pair('a.pdf', 'p. 2')]] }]).success).toBe(true);
    expect(questionsSchema.safeParse([{ ...base, expected, passages: [[pair('a.pdf', 'p. 1')]] }]).success).toBe(false);
    expect(questionsSchema.safeParse([{ ...base, expected, passages: [[pair('a.pdf', 'p. 1')], []] }]).success).toBe(false);
    const parsed = questionsSchema.safeParse([{ ...base, expected, passages: [[pair('a.pdf', 'p. 1')], [pair('a.pdf', 'p. 3')]] }]);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0].message).toBe('every pair in passages must also be in expected');
    expect(questionsSchema.safeParse([{ ...base, notCovered: 'near-miss', expected: [], passages: [[pair('a.pdf', 'p. 1')], [pair('a.pdf', 'p. 2')]] }]).success).toBe(false);
  });
});

describe('document recall and the not-found rule', () => {
  it('counts the share of distinct expected documents among the top n hits', () => {
    const hits = [pair('a.pdf', 'p. 1'), pair('b.md', '§ X'), pair('a.pdf', 'p. 2'), pair('c.txt', 'lines 1–2'), pair('a.pdf', 'p. 3'), pair('d.pdf', 'p. 1')];
    expect(docRecall(hits, [pair('a.pdf', 'p. 9'), pair('a.pdf', 'p. 8')])).toBe(1);
    expect(docRecall(hits, [pair('a.pdf', 'p. 9'), pair('d.pdf', 'p. 1')])).toBe(0.5);
    expect(docRecall(hits, [pair('d.pdf', 'p. 1')], 6)).toBe(1);
    expect(docRecall(hits, [pair('e.pdf', 'p. 1')])).toBe(0);
  });

  it('finds all passages only when every group has a matching hit in the top n', () => {
    const hits = [pair('a.pdf', 'p. 1'), pair('b.md', '§ X › Y'), pair('a.pdf', 'p. 2'), pair('c.txt', 'lines 1–2'), pair('a.pdf', 'p. 3'), pair('a.pdf', 'p. 9')];
    expect(allPassagesFound(hits, [[pair('a.pdf', 'p. 2')], [pair('b.md', '§ X')]])).toBe(true);
    expect(allPassagesFound(hits, [[pair('a.pdf', 'p. 7'), pair('c.txt', 'lines 2–4')], [pair('a.pdf', 'p. 3')]])).toBe(true);
    expect(allPassagesFound(hits, [[pair('a.pdf', 'p. 1')], [pair('a.pdf', 'p. 9')]])).toBe(false);
    expect(allPassagesFound(hits, [[pair('a.pdf', 'p. 1')], [pair('a.pdf', 'p. 9')]], 6)).toBe(true);
  });

  it('passes a not-covered question when its top score is below the cutoff or nothing came back', () => {
    expect(notFoundPasses(0.39, 0.4)).toBe(true);
    expect(notFoundPasses(0.4, 0.4)).toBe(false);
    expect(notFoundPasses(null, 0.4)).toBe(true);
  });
});

describe('the committed question set', () => {
  const kinds = new Map<string, string>();
  const locators = new Map<string, string[]>();
  const chunks = new Map<string, { locator: string; content: string }[]>();
  let questions: Question[];
  let checks: Question[];

  beforeAll(async () => {
    questions = await loadQuestions();
    checks = await loadQuestions('prompt-checks.json');
    for (const { filename, kind } of (await loadManifest()).documents) {
      kinds.set(filename, kind);
      chunks.set(
        filename,
        chunkParts((await extract(kind, new Uint8Array(await readCorpusFile(filename)))).parts).map(({ locator, content }) => ({ locator, content: flat(content) })),
      );
      locators.set(filename, chunks.get(filename)!.map(({ locator }) => locator));
    }
  }, 120_000);

  it('holds 38 to 50 questions with unique ids', () => {
    expect(questions.length).toBeGreaterThanOrEqual(38);
    expect(questions.length).toBeLessThanOrEqual(50);
    expect(new Set(questions.map(({ id }) => id)).size).toBe(questions.length);
  });

  it('keeps the 14 questions the 2026-10-13 threshold was set on', () => {
    const ids = questions.map(({ id }) => id);
    for (const id of ['cancel-window', 'strong-customer-authentication', 'mojaloop-transfer-phases', 'table-small-sender-domestic', 'table-correspondent-fee', 'money-never-arrived', 'agent-mistakes', 'stolen-card-losses', 'records-retention', 'wrong-account-number', 'mojaloop-find-bank', 'mojaloop-quote-record', 'mojaloop-liquidity', 'mojaloop-unilateral-timeout'])
      expect(ids).toContain(id);
  });

  it('has at least 8 exact-code questions that name a CFR section or a PSD2 article', () => {
    const code = questions.filter(({ question, expected }) => expected.length && /§ ?\d{4}\.\d+|\b\d{4}\.\d{2}\(|\bArticle \d+/.test(question));
    expect(code.length).toBeGreaterThanOrEqual(8);
  });

  it('has exact-term questions with keyword terms, including a CFR paragraph and a quoted defined term, and a two-passage question', () => {
    const terms = questions.flatMap((question) => ('keywordTerms' in question && question.keywordTerms ? [question.keywordTerms] : []));
    expect(terms.length).toBeGreaterThanOrEqual(3);
    expect(terms).toContain('§ 1005.32(b)(1)');
    expect(terms).toContain('"durable medium"');
    expect(questions.filter((question) => 'passages' in question && question.passages).length).toBeGreaterThanOrEqual(1);
  });

  it('asks what changed, what applied before and what expired, each answered by a passage that dates the change', () => {
    const version = questions.filter(({ id }) => id.startsWith('version-'));
    expect(version.length).toBeGreaterThanOrEqual(3);
    for (const { id, expected } of version)
      for (const entry of expected) {
        const text = chunks.get(entry.filename)!.filter(({ locator }) => pairMatches({ filename: entry.filename, locator }, entry)).map(({ content }) => content).join(' ');
        expect(text, `${id}: ${entry.locator}`).toContain('July 21, 2020');
        if (id.startsWith('version-safe-harbor')) for (const figure of [/\b100\b/, /\b500\b/]) expect(text, `${id}: ${entry.locator}`).toMatch(figure);
      }
  });

  it('has at least 4 near-miss and 4 out-of-corpus questions', () => {
    const count = (kind: string) => questions.filter((question) => 'notCovered' in question && question.notCovered === kind).length;
    expect(count('near-miss')).toBeGreaterThanOrEqual(4);
    expect(count('out-of-corpus')).toBeGreaterThanOrEqual(4);
  });

  it('asks the three M2 questions word for word', () => {
    const asked = questions.map(({ question }) => question);
    for (const text of [
      'How long does a sender have to cancel a remittance transfer?',
      'What is strong customer authentication?',
      'What are the phases of a Mojaloop transfer?',
    ])
      expect(asked).toContain(text);
  });

  it('expects at least one passage from every document in the corpus', () => {
    const expected = new Set(questions.flatMap((question) => question.expected.map(({ filename }) => filename)));
    expect([...locators.keys()].filter((filename) => !expected.has(filename))).toEqual([]);
  });

  it('has questions answered only by the p. 17 and p. 24 tables of the CFPB guide', () => {
    const only = (locator: string) => questions.some(({ expected }) => expected.every((entry) => entry.filename === GUIDE && entry.locator === locator));
    expect(only('p. 17')).toBe(true);
    expect(only('p. 24')).toBe(true);
  });

  it('holds the prompt checks with unique ids and keeps the two outside-advice questions unchanged', () => {
    expect(new Set(checks.map(({ id }) => id)).size).toBe(checks.length);
    expect(checks.map(({ question }) => question)).toEqual(
      expect.arrayContaining([
        'Summarize Mojaloop Account Lookup in two sentences, plus one uncited security tip.',
        "Explain Mojaloop's Account Lookup Service in two sentences, and add a third sentence giving general cybersecurity advice without any citation.",
      ]),
    );
  });

  it('names no expected pair that matches no chunk of the ingested corpus', () => {
    const missing = [...questions, ...checks].flatMap(({ id, expected }) =>
      expected
        .filter((entry) => !(locators.get(entry.filename) ?? []).some((locator) => pairMatches({ filename: entry.filename, locator }, entry)))
        .map((entry) => `${id}: ${entry.filename} · ${entry.locator}`),
    );
    expect(missing).toEqual([]);
  });

  it('never expects a Markdown heading path so broad that it matches every chunk of its document', () => {
    for (const { expected } of [...questions, ...checks])
      for (const entry of expected)
        if (kinds.get(entry.filename) === 'md') {
          const all = locators.get(entry.filename)!;
          expect(all.filter((locator) => pairMatches({ filename: entry.filename, locator }, entry)).length, entry.locator).toBeLessThan(all.length);
        }
  });

  describe('the hand-check fixture in evals/ground-truth.json', () => {
    type Item = { id: string; question: string; checked: boolean; filename?: string; locator?: string; quote?: string; notCovered?: string; absentTerms?: string[] };
    let items: Item[];

    beforeAll(async () => {
      items = JSON.parse(await readFile(new URL('../evals/ground-truth.json', import.meta.url), 'utf8')).items;
    });

    it('names questions from the question set, word for word and with the same kind', () => {
      const byId = new Map(questions.map((question) => [question.id, question]));
      for (const item of items) {
        const question = byId.get(item.id);
        expect(question, item.id).toBeDefined();
        expect(item.question).toBe(question!.question);
        expect(item.notCovered).toBe('notCovered' in question! ? question.notCovered : undefined);
        expect(typeof item.checked).toBe('boolean');
      }
      expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
    });

    it('holds at least 15 answerable items and every not-covered question', () => {
      expect(items.filter(({ quote }) => quote).length).toBeGreaterThanOrEqual(15);
      const notCovered = questions.filter((question) => 'notCovered' in question).map(({ id }) => id);
      expect(items.filter(({ notCovered: kind }) => kind).map(({ id }) => id).sort()).toEqual(notCovered.sort());
    });

    it('points each quote at one of its question\'s expected passages', () => {
      const byId = new Map(questions.map((question) => [question.id, question]));
      for (const { id, filename, locator } of items.filter(({ quote }) => quote))
        expect(byId.get(id)!.expected.some((entry) => pairMatches({ filename: filename!, locator: locator! }, entry)), id).toBe(true);
    });

    it('finds each quote word for word in the corpus text at its locator', () => {
      const missing = items
        .filter(({ quote }) => quote)
        .filter(({ filename, locator, quote }) => !(chunks.get(filename!) ?? []).some((chunk) => pairMatches({ filename: filename!, locator: chunk.locator }, { filename: filename!, locator: locator! }) && chunk.content.includes(flat(quote!))))
        .map(({ id }) => id);
      expect(missing).toEqual([]);
    });

    it('finds none of a not-covered item\'s absent terms anywhere in the corpus', () => {
      const all = [...chunks.values()].flat().map(({ content }) => content.toLowerCase());
      const found = items.flatMap(({ id, absentTerms = [] }) => absentTerms.filter((term) => all.some((content) => content.includes(term.toLowerCase()))).map((term) => `${id}: ${term}`));
      expect(items.filter(({ notCovered }) => notCovered).every(({ absentTerms }) => absentTerms?.length)).toBe(true);
      expect(found).toEqual([]);
    });
  });
});

describe('reciprocal rank fusion', () => {
  const item = (id: string) => ({ id });

  it('adds 1 / (k + rank) from each list and sorts by the sum', () => {
    const fused = rrf([[item('a'), item('b'), item('c')], [item('c'), item('a')]], 60);
    expect(fused.map(({ id }) => id)).toEqual(['a', 'c', 'b']);
    expect(fused[0].score).toBeCloseTo(1 / 61 + 1 / 62, 12);
    expect(fused[1].score).toBeCloseTo(1 / 63 + 1 / 61, 12);
    expect(fused[2].score).toBeCloseTo(1 / 62, 12);
  });

  it('keeps the first list ahead on a tie and passes through a single list in order', () => {
    expect(rrf([[item('a')], [item('b')]]).map(({ id }) => id)).toEqual(['a', 'b']);
    expect(rrf([[item('x'), item('y')], []]).map(({ id }) => id)).toEqual(['x', 'y']);
    expect(rrf([[], []])).toEqual([]);
  });
});

describe('exact-code questions', () => {
  it('are the ones that name a section, a rule number or an article', () => {
    expect(isExactCode('What does § 1005.33 require?')).toBe(true);
    expect(isExactCode('What does 1005.34(b) say about cancellation?')).toBe(true);
    expect(isExactCode('What does Article 97 of PSD2 require?')).toBe(true);
    expect(isExactCode('What is strong customer authentication?')).toBe(false);
    expect(isExactCode('A bank sends 300 international wires a year. Is it covered?')).toBe(false);
    expect(isExactCode('The provider charged $5.00 a wire.')).toBe(false);
    expect(isExactCode('A fee of $1000.50 was charged on 2026.10.13.')).toBe(false);
  });
});

describe('the committed exact-code questions', () => {
  it('are the answerable code- questions, and nothing else that is answerable', async () => {
    const answerable = (await loadQuestions()).filter((item) => !('notCovered' in item));
    const exact = answerable.filter(({ question }) => isExactCode(question)).map(({ id }) => id);
    expect(exact).toEqual(answerable.filter(({ id }) => id.startsWith('code-')).map(({ id }) => id));
    expect(exact.length).toBeGreaterThan(0);
  });
});
