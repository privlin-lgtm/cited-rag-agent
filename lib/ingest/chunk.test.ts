import { beforeAll, describe, expect, it } from 'vitest';
import { splitSentences } from '../agent/sentences';
import { loadManifest, readCorpusFile, type ManifestDocument } from '../corpus';
import { chunkParts, estimateTokens, MAX_TOKENS, PARENT_TOKENS, TARGET_TOKENS, type Chunk } from './chunk';
import { extract, type Paragraph, type Part } from './extract';

const paragraph = (text: string, line = 1): Paragraph => ({ text, lines: [line, line] });
const sentence = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau.';
const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => paragraph(`Paragraph ${i}. ${'word '.repeat(60).trim()}`, i + 1));

const table = (rows: number) => ['| Fee | Max |', '|---|---|', ...Array.from({ length: rows }, (_, i) => `| Wire number ${i} | up to $${i}.00 for each transfer |`)].join('\n');

describe('chunkParts', () => {
  it('packs paragraphs to about 200 estimated tokens and never exceeds 300', () => {
    const chunks = chunkParts([{ locator: 'p. 1', paragraphs: numbered(40) }]);
    expect(chunks.length).toBeGreaterThan(5);
    for (const { content } of chunks) {
      expect(estimateTokens(content)).toBeLessThanOrEqual(MAX_TOKENS);
      expect(estimateTokens(content)).toBeGreaterThan(TARGET_TOKENS / 2);
    }
  });

  it('never crosses a page, but keeps one parent for a section that runs over it', () => {
    const section = { label: 'Article 1' };
    const parts: Part[] = [
      { locator: 'p. 1', paragraphs: [{ ...paragraph('The rule.'), section }] },
      { locator: 'p. 2', paragraphs: [{ ...paragraph('The exception.'), section }, { ...paragraph('Another rule.', 2), section: { label: 'Article 2' } }] },
    ];
    expect(chunkParts(parts)).toEqual([
      { locator: 'p. 1', content: 'The rule.', section: 'Article 1', parent: 0 },
      { locator: 'p. 2', content: 'The exception.', section: 'Article 1', parent: 0 },
      { locator: 'p. 2', content: 'Another rule.', section: 'Article 2', parent: 1 },
    ]);
  });

  it('starts a new parent when a section passes 800 tokens, and repeats no text', () => {
    const section = { label: 'Long' };
    const paragraphs = numbered(40).map((item) => ({ ...item, section }));
    const chunks = chunkParts([{ locator: 'p. 1', paragraphs }]);
    const sizes = Map.groupBy(chunks, ({ parent }) => parent);
    expect(sizes.size).toBeGreaterThan(1);
    for (const group of sizes.values()) expect(group.reduce((sum, { content }) => sum + estimateTokens(content), 0)).toBeLessThanOrEqual(PARENT_TOKENS);
    expect(chunks.map(({ content }) => content).join('\n\n')).toBe(paragraphs.map(({ text }) => text).join('\n\n'));
  });

  it('splits a paragraph over 300 tokens into pieces and keeps every chunk within the ceiling', () => {
    const huge = Array.from({ length: 40 }, () => sentence).join(' ');
    const unbroken = 'x'.repeat(9000);
    for (const text of [huge, unbroken]) {
      const chunks = chunkParts([{ locator: 'p. 1', paragraphs: [paragraph(text)] }]);
      expect(chunks.length).toBeGreaterThan(1);
      for (const { content } of chunks) expect(estimateTokens(content)).toBeLessThanOrEqual(MAX_TOKENS);
    }
    const joined = chunkParts([{ locator: 'p. 1', paragraphs: [paragraph(unbroken)] }]).map(({ content }) => content).join('');
    expect(joined.length).toBe(9000);
  });

  it('labels plain-text chunks with the line range they cover', () => {
    const paragraphs = [1, 3, 5, 7].map((line) => paragraph(`Line ${line}. ${'word '.repeat(60).trim()}`, line));
    expect(chunkParts([{ locator: null, paragraphs }]).map(({ locator }) => locator)).toEqual(['lines 1–3', 'lines 5–7']);
  });

  it('reads a row of many blank cells in linear time', () => {
    const row = `| - |${'     |'.repeat(2000)} note |`;
    const started = performance.now();
    chunkParts([{ locator: null, paragraphs: [paragraph(`a | b\n${row}`)] }]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('never cuts an emoji in half when it splits text without spaces', () => {
    const text = `a${'😀'.repeat(2000)}`;
    const chunks = chunkParts([{ locator: 'p. 1', paragraphs: [paragraph(text, 1)] }]);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(({ content }) => content.isWellFormed())).toBe(true);
    expect(chunks.map(({ content }) => content).join('')).toBe(text);
  });

  it('looks for a table header once per page, however many paragraphs the page has', () => {
    const section = { label: 'TABLE 1: FEES', header: 'Transfer Fee' };
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ ...paragraph('1) a', i + 1), section }));
    const started = performance.now();
    chunkParts([{ locator: 'p. 2', paragraphs: rows }]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('never puts a table header from other lines into a text file passage', () => {
    const section = { label: 'TABLE 1: FEES', header: 'Transfer Fee' };
    const rows = Array.from({ length: 6 }, (_, i) => ({ ...paragraph(`${i ? '' : 'TABLE 1: FEES\nTransfer Fee\n'}Row ${i} ${'word '.repeat(120).trim()}`, 1 + i * 4), section }));
    const chunks = chunkParts([{ locator: null, paragraphs: rows }]);
    expect(chunks.map(({ content }) => content.includes('Transfer Fee'))).toEqual([true, false, false, false, false, false]);
  });

  it('repeats the header of a Markdown table on every chunk of its rows, and cuts only between rows', () => {
    const chunks = chunkParts([{ locator: '§ Fees', paragraphs: [paragraph(table(60))] }]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const { content } of chunks) {
      expect(content.startsWith('| Fee | Max |\n|---|---|\n| Wire number')).toBe(true);
      expect(content.split('\n').every((line) => line.endsWith('|'))).toBe(true);
      expect(estimateTokens(content)).toBeLessThanOrEqual(MAX_TOKENS);
    }
    expect(chunks.flatMap(({ content }) => content.split('\n').slice(2)).join('\n')).toBe(table(60).split('\n').slice(2).join('\n'));
  });

  it('repeats a PDF table header on the later chunks of a page that prints it, and not on a page that does not', () => {
    const section = { label: 'TABLE 1: FEES', header: 'Example Fee' };
    const rows = (from: number) => Array.from({ length: 4 }, (_, i) => ({ ...paragraph(`Row ${from + i}. ${'word '.repeat(80).trim()}`, i + 2), section }));
    const chunks = chunkParts([
      { locator: 'p. 1', paragraphs: [{ ...paragraph('TABLE 1: FEES\nExample Fee'), section }, ...rows(0)] },
      { locator: 'p. 2', paragraphs: rows(4) },
    ]);
    const headed = (page: string) => chunks.filter(({ locator }) => locator === page).map(({ content }) => content.split('\n').includes('Example Fee'));
    expect(headed('p. 1').length).toBeGreaterThan(1);
    expect(headed('p. 1').every(Boolean)).toBe(true);
    expect(headed('p. 2').some(Boolean)).toBe(false);
  });
});

describe('chunkParts on the committed corpus', () => {
  let chunked: { document: ManifestDocument; pages: number | null; chunks: Chunk[] }[];

  beforeAll(async () => {
    const { documents } = await loadManifest();
    chunked = await Promise.all(
      documents.map(async (document) => {
        const { pages, parts } = await extract(document.kind, new Uint8Array(await readCorpusFile(document.filename)));
        return { document, pages, chunks: chunkParts(parts) };
      }),
    );
  }, 180_000);

  it('produces chunks for every document, none over 300 estimated tokens', () => {
    expect(chunked).toHaveLength(9);
    for (const { document, chunks } of chunked) {
      expect(chunks.length, document.filename).toBeGreaterThan(0);
      for (const { content } of chunks) expect(estimateTokens(content), document.filename).toBeLessThanOrEqual(MAX_TOKENS);
    }
  });

  it('gives every PDF chunk a p. N locator inside the document, every Markdown chunk a heading path and every text chunk a line range', () => {
    for (const { document, pages, chunks } of chunked)
      for (const { locator } of chunks)
        if (document.kind === 'pdf') {
          expect(locator, document.filename).toMatch(/^p\. \d+$/);
          expect(Number(locator.slice(3)), document.filename).toBeLessThanOrEqual(pages ?? 0);
        } else if (document.kind === 'md') expect(locator, document.filename).toMatch(/^§ \S/);
        else expect(locator, document.filename).toMatch(/^lines \d+–\d+$/);
  });

  it('leaves the CFPB guide and PSD2 running headers out of every chunk', () => {
    const chunksOf = (filename: string) => chunked.find(({ document }) => document.filename === filename)?.chunks ?? [];
    const guide = chunksOf('cfpb_remittance-transfers_small-entity-compliance-guide.pdf');
    expect(guide.length).toBeGreaterThan(0);
    for (const { content } of guide) expect(content).not.toContain('CONSUMER FINANCIAL PROTECTION BUREAU v 5.0');
    const psd2 = chunksOf('directive-eu-2015-2366-psd2.pdf');
    expect(psd2.length).toBeGreaterThan(0);
    for (const { content } of psd2) for (const line of content.split('\n')) expect(line).not.toMatch(/^EN.*Official Journal of the European Union/);
  });

  it('splits every chunk into sentence blocks that rejoin to the chunk text', () => {
    for (const { document, chunks } of chunked)
      for (const { content } of chunks) expect(splitSentences(content).join(' '), document.filename).toBe(collapse(content));
  });

  it('keeps each "12 CFR 1005.xx" and "§ 1005.xx" citation inside one block', () => {
    let seen = 0;
    for (const { chunks } of chunked)
      for (const { content } of chunks) {
        const blocks = splitSentences(content);
        for (const [citation] of collapse(content).matchAll(/12 (?:C\.F\.R\.|CFR) (?:§ ?)?1005\.\d+(?:\([a-z0-9]+\))*|§ 1005\.\d+(?:\([a-z0-9]+\))*/g)) {
          seen++;
          expect(
            blocks.some((block) => block.includes(citation)),
            citation,
          ).toBe(true);
        }
      }
    expect(seen).toBeGreaterThan(0);
  });
});
