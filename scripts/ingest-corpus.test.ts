import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadManifest, readCorpusFile, type Manifest } from '../lib/corpus';
import { pgliteDb, type Db } from '../lib/db';
import { fakeEmbedder } from '../lib/fake-embedder';
import { ingestDocument } from '../lib/ingest';
import { keywordSearch } from '../lib/search';
import { ingestCorpus } from './ingest-corpus';
import { migrate } from './migrate';

vi.mock('../lib/corpus', async (original) => {
  const actual = await original<typeof import('../lib/corpus')>();
  return { ...actual, loadManifest: vi.fn(actual.loadManifest), readCorpusFile: vi.fn(actual.readCorpusFile) };
});

let db: Db;

beforeAll(async () => {
  db = await pgliteDb();
  await migrate(db);
});

describe('ingestCorpus', () => {
  it('ingests every manifest document, then skips them all on a second run', { timeout: 300_000 }, async () => {
    const first = await ingestCorpus(db, fakeEmbedder);
    expect(first).toHaveLength(9);
    for (const report of first) {
      expect(report.status, report.filename).toBe('ingested');
      expect(report.chunks, report.filename).toBeGreaterThan(0);
    }
    expect(first.filter((report) => report.status === 'ingested' && report.pages !== null).map(({ filename }) => filename)).toHaveLength(3);
    const [{ chunks }] = await db.query<{ chunks: number }>('select count(*)::int as chunks from chunks');
    expect(chunks).toBe(first.reduce((sum, { chunks: n }) => sum + n, 0));

    const second = await ingestCorpus(db, fakeEmbedder);
    expect(second.map(({ status }) => status)).toEqual(Array(9).fill('skipped'));
    expect(second.map(({ chunks: n }) => n)).toEqual(first.map(({ chunks: n }) => n));
  });
});

describe('a corpus document that left the manifest', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  let own: Db;
  let manifest: Manifest;

  const listing = (...filenames: string[]) =>
    vi.mocked(loadManifest).mockResolvedValue({ ...manifest, documents: manifest.documents.filter(({ filename }) => filenames.includes(filename)) });
  const stored = async () => (await own.query<{ filename: string }>('select filename from documents order by filename')).map(({ filename }) => filename);
  const add = (filename: string, text: string, collection = 'corpus') => ingestDocument(own, fakeEmbedder, { collection, filename, kind: 'md', data: bytes(text) });

  const LOOKUP = 'mojaloop/account-lookup-service.md';
  const SETTLEMENT = 'mojaloop/settlement-basic-concepts.md';

  beforeAll(async () => {
    manifest = await (await vi.importActual<typeof import('../lib/corpus')>('../lib/corpus')).loadManifest();
  });

  beforeEach(async () => {
    vi.mocked(readCorpusFile).mockImplementation((await vi.importActual<typeof import('../lib/corpus')>('../lib/corpus')).readCorpusFile);
    own = await pgliteDb();
    await migrate(own);
    listing(LOOKUP, SETTLEMENT);
    await ingestCorpus(own, fakeEmbedder);
  });

  it('is reported and kept without prune, so an older checkout cannot delete a newer document', async () => {
    await add('newer.md', '# Newer\nadded on another branch');
    const reports = await ingestCorpus(own, fakeEmbedder);
    expect(reports.at(-1)).toEqual({ filename: 'newer.md', status: 'unlisted', chunks: 1 });
    expect(await stored()).toContain('newer.md');
  });

  it('is removed with its passages, reported, and no longer found by search', async () => {
    await add('retired.md', '# Retired\nThe zebrafish tariff is 41.');
    const [{ id }] = await own.query<{ id: string }>("select id::text as id from documents where filename = 'retired.md'");
    expect(await keywordSearch(own, 'zebrafish', { documentIds: [id] })).toHaveLength(1);
    const seen: string[] = [];

    const reports = await ingestCorpus(own, fakeEmbedder, ({ filename, status }) => seen.push(`${filename} ${status}`), { prune: true });

    expect(reports.at(-1)).toEqual({ filename: 'retired.md', status: 'removed', chunks: 1 });
    expect(seen.at(-1)).toBe('retired.md removed');
    expect(await stored()).toEqual([LOOKUP, SETTLEMENT]);
    expect(await keywordSearch(own, 'zebrafish', { documentIds: [id] })).toEqual([]);
    expect(await own.query('select 1 from chunks where document_id = $1::uuid', [id])).toEqual([]);
  });

  it('never touches an upload, even one with the same filename', async () => {
    await add('retired.md', '# Retired\nold corpus text');
    await add('retired.md', '# Mine\nuploaded text', 'upload:abc');
    await ingestCorpus(own, fakeEmbedder, undefined, { prune: true });
    expect(await own.query('select collection from documents where filename = $1', ['retired.md'])).toEqual([{ collection: 'upload:abc' }]);
  });

  it('stops before any change when the manifest dropped a document whose file is still committed', async () => {
    listing(LOOKUP);
    const embed = vi.fn(fakeEmbedder);
    await expect(ingestCorpus(own, embed, undefined, { prune: true })).rejects.toThrow(/still in corpus\/files: mojaloop\/settlement-basic-concepts\.md/);
    expect(embed).not.toHaveBeenCalled();
    expect(await stored()).toEqual([LOOKUP, SETTLEMENT]);
  });

  it('stops before any change when it would remove more documents than the manifest keeps', async () => {
    for (const n of [1, 2, 3]) await add(`retired-${n}.md`, `# Retired\ntext ${n}`);
    await expect(ingestCorpus(own, fakeEmbedder, undefined, { prune: true })).rejects.toThrow(/would remove 3 documents and keep 2.*retired-1\.md, retired-2\.md, retired-3\.md/);
    expect(await stored()).toHaveLength(5);
  });

  it('stops on an empty manifest', async () => {
    listing();
    await expect(ingestCorpus(own, fakeEmbedder, undefined, { prune: true })).rejects.toThrow(/Nothing was changed/);
    expect(await stored()).toEqual([LOOKUP, SETTLEMENT]);
  });

  it('removes nothing when a manifest document fails to ingest', async () => {
    await add('retired.md', '# Retired\nold text');
    vi.mocked(readCorpusFile).mockRejectedValue(new Error('unreadable'));
    await expect(ingestCorpus(own, fakeEmbedder, undefined, { prune: true })).rejects.toThrow('unreadable');
    expect(await stored()).toContain('retired.md');
  });

  it('keeps only the new text when a document changes in place', async () => {
    const tariff = (n: number) => async () => Buffer.from(`# Fees\nThe zebrafish tariff is ${n}.`);
    vi.mocked(readCorpusFile).mockImplementation(tariff(41));
    await ingestCorpus(own, fakeEmbedder);
    vi.mocked(readCorpusFile).mockImplementation(tariff(57));
    await ingestCorpus(own, fakeEmbedder);
    const rows = await own.query<{ content: string }>('select content from chunks');
    expect(rows).toHaveLength(2);
    for (const { content } of rows) expect(content).toContain('57');
  });
});
