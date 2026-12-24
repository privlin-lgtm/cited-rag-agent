import { readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { INGEST_VERSION } from '../lib/ingest';
import { makePdf } from '../lib/test-pdf';
import { diffIngest, hasLoss, lostText, pipelineAt, report, workingTree, type Pipeline, type Source } from './ingest-diff';

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const edited = (edit: (data: Uint8Array) => Uint8Array): Pipeline => ({
  version: workingTree.version + 1,
  extract: (kind, data) => workingTree.extract(kind, edit(data)),
  ingestDocument: (db, embed, input, version) => workingTree.ingestDocument(db, embed, { ...input, data: edit(input.data) }, version),
});
const without = (part: string) => (data: Uint8Array) => text(new TextDecoder().decode(data).replace(part, ''));

const pages = ['alpha', 'bravo', 'charlie'].map((name) => [`Page ${name} opens here.`, `A sender may cancel transfer ${name} within 30 minutes.`]);
const pdf: Source = { filename: 'guide.pdf', kind: 'pdf', data: makePdf(pages) };
const rules: Source = { filename: 'rules.txt', kind: 'txt', data: text('Article 97\n\nThe first rule applies.\n\nArticle 97\n\nThe second rule applies.') };

const diffOf = async (head: Pipeline, source: Source) => (await diffIngest(workingTree, head, [source]))[0];
const passage = (content: string) => ({ locator: 'p. 1', content });

describe('diffIngest', () => {
  it('finds no change and no loss when both sides are the same', async () => {
    const diffs = await diffIngest(workingTree, workingTree, [pdf, rules]);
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
    expect(diff.lostInExtraction).toEqual(pages[1].map((content) => ({ locator: 'p. 2', content, count: 1 })));
    expect(hasLoss(diff)).toBe(true);
  });

  it('reports a dropped page even when no text went with it', async () => {
    const diff = await diffOf(workingTree, pdf);
    expect(hasLoss({ ...diff, head: { ...diff.head, pages: 2 } })).toBe(true);
  });

  it('reports one lost copy of a line that is still there elsewhere', async () => {
    const diff = await diffOf(edited(without('Article 97\n\n')), rules);
    expect(diff.lostInExtraction).toEqual([{ locator: 'lines 1–1', content: 'Article 97', count: 1 }]);
  });

  it('reports text that was extracted but never reached a stored chunk', async () => {
    const diff = await diffOf({ ...edited(without('The second rule applies.')), extract: workingTree.extract }, rules);
    expect(diff.lostInExtraction).toEqual([]);
    expect(diff.lostInChunking).toEqual([{ locator: 'lines 7–7', content: 'The second rule applies.', count: 1 }]);
    expect(hasLoss(diff)).toBe(true);
  });
});

describe('lostText', () => {
  it('is empty when the same text is only cut or wrapped differently', () => {
    const before = [passage('The fee is due.\nThe sender\nmay cancel. It is free.')];
    expect(lostText(before, [passage('The fee is due. The sender may'), passage('cancel.\n\nIt is free.')])).toEqual([]);
  });

  it('is empty when chunks repeat text as overlap', () => {
    expect(lostText([passage('One. Two. Three.')], [passage('One. Two.'), passage('Two. Three.')])).toEqual([]);
  });
});

describe('report', () => {
  it('shows a one-off loss next to a header that was dropped from every page', () => {
    const stages = { pages: 9, parts: 9, paragraphs: 9, chunks: 9, tokens: 90 };
    const headers = Array.from({ length: 9 }, (_, i) => ({ locator: `p. ${i + 1}`, content: `Procedures ${i + 1}`, count: 1 }));
    const lines = report(
      {
        filename: 'exam.pdf',
        base: stages,
        head: { ...stages, tokens: 80 },
        lostInExtraction: [...headers, { locator: 'p. 9', content: 'The fee is due.', count: 1 }],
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
      '  text lost in extraction: 10 (2 apart from their numbers)',
      '    p. 1  (9×) Procedures 1',
      '    p. 9  The fee is due.',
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
