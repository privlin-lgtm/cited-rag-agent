import { readdir } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../lib/db';
import { INGEST_VERSION } from '../lib/ingest';
import { makePdf } from '../lib/test-pdf';
import { diffIngest, hasLoss, lostText, pipelineAt, report, scratchDb, withoutOverlap, workingTree, type Pipeline, type Source } from './ingest-diff';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const edited = (edit: (data: Uint8Array) => Uint8Array): Pipeline => ({
  version: workingTree.version + 1,
  extract: (kind, data) => workingTree.extract(kind, edit(data)),
  ingestDocument: (db, embed, input) => workingTree.ingestDocument(db, embed, { ...input, data: edit(input.data) }),
});
const without = (part: string) => (data: Uint8Array) => text(new TextDecoder().decode(data).replace(part, ''));

const pages = ['alpha', 'bravo', 'charlie'].map((name) => [`Page ${name} opens here.`, `A sender may cancel transfer ${name} within 30 minutes.`]);
const pdf: Source = { filename: 'guide.pdf', kind: 'pdf', data: makePdf(pages) };
const rules: Source = { filename: 'rules.txt', kind: 'txt', data: text('Article 97\n\nThe first rule applies.\n\nArticle 97\n\nThe second rule applies.') };

let db: Db;
beforeAll(async () => {
  db = await scratchDb();
});
const diffAll = async (head: Pipeline, sources: Source[]) => {
  await db.query('delete from documents');
  return diffIngest(db, workingTree, head, sources);
};
const diffOf = async (head: Pipeline, source: Source) => (await diffAll(head, [source]))[0];
const passage = (content: string) => ({ locator: 'p. 1', content });

describe('diffIngest', () => {
  it('finds no change and no loss when both sides are the same', async () => {
    const diffs = await diffAll(workingTree, [pdf, rules]);
    expect(diffs.map(({ filename }) => filename)).toEqual(['guide.pdf', 'rules.txt']);
    for (const diff of diffs) {
      expect(diff.head).toEqual(diff.base);
      expect(diff.changed).toEqual([]);
      expect(hasLoss(diff)).toBe(false);
    }
    expect(diffs[0].base).toMatchObject({ pages: 3, parts: 3, chunks: 3 });
  });

  it('reports a page that lost all its text, with its locator', async () => {
    const diff = await diffOf(edited(() => makePdf([pages[0], [], pages[2]])), pdf);
    expect(diff.base).toMatchObject({ pages: 3, parts: 3 });
    expect(diff.head).toMatchObject({ pages: 3, parts: 2 });
    expect(diff.lostInExtraction).toEqual(pages[1].map((content) => ({ locators: ['p. 2'], content, count: 1 })));
    expect(hasLoss(diff)).toBe(true);
  });

  it('reports a dropped page even when no text went with it', async () => {
    const diff = await diffOf(workingTree, pdf);
    expect(hasLoss({ ...diff, head: { ...diff.head, pages: 2 } })).toBe(true);
  });

  it('reports one lost copy of a line that is still there elsewhere', async () => {
    const diff = await diffOf(edited(without('Article 97\n\n')), rules);
    expect(diff.lostInExtraction).toEqual([{ locators: ['lines 1–1', 'lines 5–5'], content: 'Article 97', count: 1 }]);
  });

  it('names the copy that was lost when the others are still in place', async () => {
    const diff = await diffOf(edited(without('\n\nArticle 97\n\nThe second rule applies.')), rules);
    expect(diff.lostInExtraction).toEqual([
      { locators: ['lines 5–5'], content: 'Article 97', count: 1 },
      { locators: ['lines 7–7'], content: 'The second rule applies.', count: 1 },
    ]);
  });

  it('reports a repeated sentence lost in chunking although a chunk overlap repeats another copy', async () => {
    const fee = 'The sender must pay the fee.';
    const filler = (word: string) => Array.from({ length: 36 }, (_, i) => `The ${word} rule ${i} applies to every transfer.`).join(' ');
    const source: Source = { filename: 'fees.txt', kind: 'txt', data: text([filler('first'), fee, filler('second'), filler('third'), `${fee} It is due now.`].join('\n\n')) };
    expect((await diffOf(workingTree, source)).lostInChunking).toEqual([]);
    const chunks = await diffOf({ ...edited(without(`${fee} It`)), extract: workingTree.extract }, source);
    expect(chunks.lostInChunking).toContainEqual(expect.objectContaining({ content: fee, count: 1 }));
  });

  it('reports text that was extracted but never reached a stored chunk', async () => {
    const diff = await diffOf({ ...edited(without('The second rule applies.')), extract: workingTree.extract }, rules);
    expect(diff.lostInExtraction).toEqual([]);
    expect(diff.lostInChunking).toEqual([{ locators: ['lines 7–7'], content: 'The second rule applies.', count: 1 }]);
    expect(hasLoss(diff)).toBe(true);
  });
});

describe('lostText', () => {
  it('is empty when the same text is only cut or wrapped differently', () => {
    const before = [passage('The fee is due.\nThe sender\nmay cancel. It is free.')];
    expect(lostText(before, [passage('The fee is due. The sender may'), passage('cancel.\n\nIt is free.')])).toEqual([]);
  });

  it('is empty when chunks repeat text as overlap', () => {
    expect(lostText([passage('One. Two. Three.')], withoutOverlap([passage('One. Two.'), passage('Two. Three.')]))).toEqual([]);
  });

  it('keeps a sentence that ends one page and starts the next', () => {
    const chunks = [{ locator: 'p. 1', content: 'One. Checklist.' }, { locator: 'p. 2', content: 'Checklist. Two.' }];
    expect(withoutOverlap(chunks).map(({ content }) => content)).toEqual(['One.\nChecklist.', 'Checklist.\nTwo.']);
  });

  it('counts a repeated sentence without the copy in the overlap', () => {
    const chunks = [passage('One. Two.'), passage('Two. Three.')];
    expect(withoutOverlap(chunks).map(({ content }) => content)).toEqual(['One.\nTwo.', 'Three.']);
    expect(lostText([passage('One. Two. Three. Two.')], withoutOverlap(chunks))).toEqual([{ locators: ['p. 1'], content: 'Two.', count: 1 }]);
  });
});

describe('report', () => {
  it('shows a one-off loss next to a header that was dropped from every page', () => {
    const stages = { pages: 9, parts: 9, paragraphs: 9, chunks: 9, tokens: 90 };
    const headers = Array.from({ length: 9 }, (_, i) => ({ locators: [`p. ${i + 1}`], content: `Procedures ${i + 1}`, count: 1 }));
    const lines = report(
      {
        filename: 'exam.pdf',
        base: stages,
        head: { ...stages, tokens: 80 },
        lostInExtraction: [...headers, { locators: ['p. 1', 'p. 2', 'p. 3', 'p. 9'], content: 'The fee is due.', count: 1 }, { locators: ['p. 9'], content: 'It is final.', count: 1 }],
        lostInChunking: [],
        changed: [{ ord: 4, base: passage('Procedures 1 The fee'), head: null }],
      },
      2,
    ).split('\n');
    expect(lines).toEqual([
      'exam.pdf',
      '  pages            9 → 9',
      '  parts            9 → 9',
      '  paragraphs       9 → 9',
      '  chunks           9 → 9',
      '  tokens          90 → 80      -10',
      '  text lost in extraction: 11 (3 apart from their numbers)',
      '    p. 1  Procedures 1',
      '    p. 2  Procedures 2',
      '      … 7 more like this with other numbers',
      '    p. 1 or p. 2 or p. 3 or 1 more  The fee is due.',
      '    … 1 more, shown with a higher --samples',
      '  chunks changed: 1',
      '    #4',
      '      - p. 1  Procedures 1 The fee',
      '      + (none)',
    ]);
  });
});

describe('pipelineAt', () => {
  it('loads the ingest code of a commit and leaves no files behind', { timeout: 60_000 }, async () => {
    const head = await pipelineAt('HEAD');
    expect(head.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(head.version).toBeGreaterThanOrEqual(1);
    expect(head.version).toBeLessThanOrEqual(INGEST_VERSION);
    expect((await head.extract('txt', rules.data)).parts).toHaveLength(1);
    expect((await readdir('.')).filter((name) => name.startsWith('.ingest-diff-'))).toEqual([]);
  });

  it('fails on a ref that does not exist', async () => {
    await expect(pipelineAt('no-such-ref')).rejects.toThrow('no-such-ref');
  });
});
