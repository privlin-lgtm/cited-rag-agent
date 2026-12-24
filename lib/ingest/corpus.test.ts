import { extractText } from 'unpdf';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadManifest, readCorpusFile } from '../corpus';
import { chunkParts, type Chunk } from './chunk';
import { extract } from './extract';

const GUIDE = 'cfpb_remittance-transfers_small-entity-compliance-guide.pdf';
const EXAM = 'cfpb_remittance-transfer-examination-procedures.pdf';
const PSD2 = 'directive-eu-2015-2366-psd2.pdf';
const REGULATION = 'regulation-e-subpart-b.txt';

const chunks = new Map<string, Chunk[]>();
const kinds = new Map<string, string>();

beforeAll(async () => {
  for (const { filename, kind } of (await loadManifest()).documents) {
    kinds.set(filename, kind);
    chunks.set(filename, chunkParts((await extract(kind, new Uint8Array(await readCorpusFile(filename)))).parts));
  }
}, 120_000);

describe('the committed corpus at ingest version 4', () => {
  it('has no running header from the exam procedures left in any passage', () => {
    expect(chunks.get(EXAM)!.filter(({ content }) => content.includes('CFPB February 2022 Procedures'))).toEqual([]);
  });

  it('keeps every line of PSD2 that starts with "Article 97"', async () => {
    const { text } = await extractText(new Uint8Array(await readCorpusFile(PSD2)), { mergePages: false });
    const lines = (value: string) => value.split(/\r\n?|\n/).filter((line) => line.trim().startsWith('Article 97')).length;
    const raw = text.reduce((sum, page) => sum + lines(page), 0);
    const kept = (await extract('pdf', new Uint8Array(await readCorpusFile(PSD2)))).parts.reduce(
      (sum, { paragraphs }) => sum + paragraphs.reduce((inner, { text: paragraph }) => inner + lines(paragraph), 0),
      0,
    );
    expect(raw).toBe(6);
    expect(kept).toBe(raw);
  });

  it('finds all 117 articles of PSD2 in order, each opening its own section', () => {
    const labels = chunks.get(PSD2)!.map(({ section }) => section);
    const articles = labels.filter((label, i) => label !== labels[i - 1]).flatMap((label) => /^Article (\d+) /.exec(label ?? '')?.[1] ?? []);
    expect(articles).toEqual(Array.from({ length: 117 }, (_, i) => String(i + 1)));
  });

  it('puts hand-labelled paragraphs in their section', () => {
    const boundaries: [string, string, string][] = [
      [PSD2, 'the payer may be obliged to bear the losses', 'Article 74 '],
      [PSD2, 'the payer’s payment service provider refunds the payer', 'Article 73 '],
      [PSD2, 'compensate the account servicing payment service provider at its request for the losses incurred', 'Article 73 '],
      [PSD2, '‘strong customer authentication’ means', 'Article 4 '],
      [GUIDE, 'Remittance transfer providers must also give senders a receipt', '4.1.2 Receipt'],
      [GUIDE, 'Bank pays the $5 fee', '4.1.1 Pre-payment disclosure › TABLE 3: '],
      [GUIDE, 'Bank sent 300 international consumer\nwire transfers and 300 domestic', '3.2.2 Normal course of business › TABLE 2: '],
      [GUIDE, 'Money transmitters, depository institutions, credit', '3.2.1 Definition of remittance transfer provider'],
      [EXAM, 'must, within three business days of receiving the request, refund all funds', 'V. Procedures for Cancellation and Refund of Remittance Transfers'],
      [EXAM, 'A remittance transfer provider is strictly liable', 'VI. Acts of Agents'],
      [EXAM, 'The representation, omission, act, or practice misleads', 'XI. Other Risks to Consumers'],
      [EXAM, 'Appendix A of Regulation E contains model clauses', 'Model Disclosure Clauses and Forms'],
      [REGULATION, 'no later than 30 minutes after the sender makes payment', '§ 1005.34 '],
      [REGULATION, 'liable for any violation of this subpart by an agent', '§ 1005.35 '],
    ];
    for (const [filename, quote, section] of boundaries) {
      const holding = chunks.get(filename)!.filter(({ content }) => content.replace(/\s+/g, ' ').includes(quote.replace(/\s+/g, ' ')));
      expect(holding.map(({ section: found }) => found?.slice(0, section.length)), quote).toContain(section);
    }
  });

  it('keeps the exception for domestic wires in a passage with its table header', () => {
    const [passage] = chunks.get(GUIDE)!.filter(({ content }) => content.includes('300 domestic'));
    expect(passage).toMatchObject({ locator: 'p. 17', section: expect.stringContaining('NORMAL COURSE OF BUSINESS SAFE HARBOR') });
    expect(passage.content.startsWith('Example Yes No\n')).toBe(true);
    expect(passage.content.replace(/\s+/g, ' ')).toContain('Domestic transfers are not covered by the Rule');
  });

  it('never repeats a heading segment back to back in a Markdown locator', () => {
    const markdown = [...chunks].filter(([filename]) => kinds.get(filename) === 'md');
    expect(markdown.length).toBeGreaterThan(0);
    for (const [filename, list] of markdown)
      for (const { locator } of list) {
        const segments = locator.replace(/^§ /, '').split(' › ');
        expect(segments.filter((segment, i) => segment === segments[i - 1]), `${filename} ${locator}`).toEqual([]);
      }
  });

  it('gives every PDF passage a page locator', () => {
    const pdf = [...chunks].filter(([filename]) => kinds.get(filename) === 'pdf');
    expect(pdf).toHaveLength(3);
    for (const [filename, list] of pdf) for (const { locator } of list) expect(locator, filename).toMatch(/^p\. \d+$/);
  });
});
