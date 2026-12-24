import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const pairSchema = z.object({ filename: z.string().min(1), locator: z.string().min(1) });

export const questionsSchema = z.array(
  z.union([
    z
      .strictObject({
        id: z.string().regex(/^[a-z0-9-]+$/),
        question: z.string().min(1),
        expected: z.array(pairSchema).min(1),
        keywordTerms: z.string().min(1).max(200).optional(),
        passages: z.array(z.array(pairSchema).min(1)).min(2).optional(),
      })
      .refine(
        ({ expected, passages = [] }) => passages.flat().every((pair) => expected.some((entry) => entry.filename === pair.filename && entry.locator === pair.locator)),
        'every pair in passages must also be in expected',
      ),
    z.strictObject({
      id: z.string().regex(/^[a-z0-9-]+$/),
      question: z.string().min(1),
      notCovered: z.enum(['near-miss', 'out-of-corpus']),
      expected: z.array(pairSchema).length(0),
    }),
  ]),
);

export type Question = z.infer<typeof questionsSchema>[number];
export type Pair = z.infer<typeof pairSchema>;

export const loadQuestions = async (file: 'questions.json' | 'prompt-checks.json' = 'questions.json') =>
  questionsSchema.parse(JSON.parse(await readFile(new URL(`../evals/${file}`, import.meta.url), 'utf8')));

const lineRange = (locator: string) => {
  const match = /^lines (\d+)–(\d+)$/.exec(locator);
  return match ? [Number(match[1]), Number(match[2])] : null;
};

const locatorMatches = (found: string, expected: string) => {
  const [a, b] = [lineRange(found), lineRange(expected)];
  if (a || b) return !!a && !!b && a[0] <= b[1] && b[0] <= a[1];
  return found === expected || (expected.startsWith('§ ') && found.startsWith(`${expected} › `));
};

export const pairMatches = (found: Pair, expected: Pair) => found.filename === expected.filename && locatorMatches(found.locator, expected.locator);

export const firstMatchRank = (found: Pair[], expected: Pair[]) => {
  const index = found.findIndex((hit) => expected.some((pair) => pairMatches(hit, pair)));
  return index < 0 ? null : index + 1;
};

export const docRecall = (found: Pair[], expected: Pair[], n = 5) => {
  const wanted = new Set(expected.map(({ filename }) => filename));
  const seen = new Set(found.slice(0, n).map(({ filename }) => filename));
  return [...wanted].filter((filename) => seen.has(filename)).length / wanted.size;
};

export const allPassagesFound = (found: Pair[], passages: Pair[][], n = 5) => passages.every((group) => firstMatchRank(found.slice(0, n), group) !== null);

export const notFoundPasses = (topScore: number | null, cutoff: number) => topScore === null || topScore < cutoff;

export const scoreRanks = (ranks: (number | null)[]) => {
  const within = (k: number) => ranks.filter((rank) => rank !== null && rank <= k).length;
  return {
    total: ranks.length,
    hit1: within(1),
    hit3: within(3),
    hit5: within(5),
    mrr: ranks.reduce<number>((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / ranks.length,
  };
};

export const isExactCode = (question: string) => /§|(?<![$€£\d.,])\b1\d{3}\.\d+|\b(?:Article|Section|Annex|Recital)\s+\d+/i.test(question);

export const rrf = <T extends { id: string }>(lists: T[][], k = 60) => {
  const fused = new Map<string, { item: T; score: number }>();
  for (const list of lists)
    for (const [i, item] of list.entries()) {
      const entry = fused.get(item.id) ?? { item, score: 0 };
      entry.score += 1 / (k + i + 1);
      fused.set(item.id, entry);
    }
  return [...fused.values()].sort((a, b) => b.score - a.score).map(({ item, score }) => ({ ...item, score }));
};
