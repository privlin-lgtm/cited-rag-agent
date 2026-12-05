import { readFile } from 'node:fs/promises';
import type { TextCitation } from '@anthropic-ai/sdk/resources/messages';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { migrate } from '../../scripts/migrate';
import { loadManifest, readCorpusFile } from '../corpus';
import { pgliteDb, type Db } from '../db';
import { fakeEmbedder } from '../fake-embedder';
import { ingestDocument, INGEST_VERSION } from '../ingest';
import { checkCitations, type SentResult } from './citations';
import { splitSentences } from './sentences';

const outcome = z.enum(['ok', 'index', 'blocks', 'chunk', 'scope', 'text', 'quote']);
const citation = z.object({
  type: z.literal('search_result_location'),
  cited_text: z.string(),
  source: z.string(),
  title: z.string().nullable(),
  search_result_index: z.int(),
  start_block_index: z.int(),
  end_block_index: z.int(),
});
const fixtureSchema = z.object({
  ingestVersion: z.int(),
  documents: z.array(z.string()).min(1),
  runs: z
    .array(
      z.object({
        name: z.string(),
        planted: z.string().nullable(),
        outOfScope: z.array(z.string()).optional(),
        question: z.string(),
        sent: z.array(z.object({ file: z.string(), ord: z.int(), locator: z.string(), round: z.int(), blocks: z.array(z.string()).min(1) })).min(1),
        content: z.array(z.object({ type: z.literal('text'), text: z.string(), citations: z.array(citation).optional() })).min(1),
        expect: z.array(outcome),
      }),
    )
    .min(1),
});

const fixture = fixtureSchema.parse(JSON.parse(await readFile(new URL('../fixtures/citation-regression.json', import.meta.url), 'utf8')));
const good = fixture.runs.filter(({ planted }) => planted === null);
const planted = fixture.runs.filter(({ planted }) => planted !== null);

let db: Db;
const ids = new Map<string, string>();

beforeAll(async () => {
  db = await pgliteDb();
  await migrate(db);
  const manifest = await loadManifest();
  for (const filename of fixture.documents) {
    const { kind } = manifest.documents.find((document) => document.filename === filename) ?? { kind: undefined };
    if (!kind) throw new Error(`${filename} is not in corpus/manifest.json`);
    await ingestDocument(db, fakeEmbedder, { collection: 'corpus', filename, kind, data: new Uint8Array(await readCorpusFile(filename)) });
    ids.set(filename, (await db.query<{ id: string }>('select id::text as id from documents where filename = $1', [filename]))[0].id);
  }
}, 60_000);

const replay = async (run: (typeof fixture.runs)[number]) => {
  const sent: SentResult[] = [];
  for (const entry of run.sent) {
    const [row] = await db.query<{ id: string; document_id: string; locator: string }>(
      `select c.id::text as id, c.document_id::text as document_id, c.locator
       from chunks c join documents d on d.id = c.document_id
       where d.filename = $1 and c.ord = $2`,
      [entry.file, entry.ord],
    );
    expect(row, `${run.name}: ${entry.file} has no passage ${entry.ord}`).toBeDefined();
    expect(row.locator, `${run.name}: ${entry.file} passage ${entry.ord} moved`).toBe(entry.locator);
    sent.push({ index: sent.length, chunkId: row.id, documentId: row.document_id, file: entry.file, locator: entry.locator, score: null, blocks: entry.blocks, round: entry.round });
  }
  const scope = new Set([...ids].filter(([filename]) => !run.outOfScope?.includes(filename)).map(([, id]) => id));
  const citations = run.content.flatMap((block) => block.citations ?? []);
  const checked = await checkCitations(db, sent, scope, citations satisfies TextCitation[], () => null);
  const outcomes = checked.results.map((result, i) => {
    if (!result.ok) return result.reason;
    let from = 0;
    for (const block of sent[citations[i].search_result_index].blocks.slice(...result.blocks)) {
      const at = citations[i].cited_text.indexOf(block, from);
      if (at < 0) return 'quote';
      from = at + block.length;
    }
    return 'ok';
  });
  return { outcomes, ...checked };
};

describe('the offline citation regression set', () => {
  it('was recorded at the current ingest version', () => {
    expect(fixture.ingestVersion, 'the corpus passages changed: record lib/fixtures/citation-regression.json again').toBe(INGEST_VERSION);
  });

  it.each(good.map((run) => [run.name, run] as const))('passes every citation of %s', async (_, run) => {
    const { outcomes } = await replay(run);
    expect(run.expect.every((value) => value === 'ok')).toBe(true);
    expect(outcomes).toEqual(run.expect);
  });

  it.each(fixture.runs.map((run) => [run.name, run] as const))('shows only stored text in the excerpts of %s', async (_, run) => {
    const { results, excerpts } = await replay(run);
    for (const result of results) {
      if (!result.ok) continue;
      const [stored] = await db.query<{ content: string }>('select content from chunks where id = $1::bigint', [result.chunkId]);
      const excerpt = excerpts.find(({ n }) => n === result.excerpt);
      expect(excerpt?.blocks.map(({ text }) => text)).toEqual(splitSentences(stored.content));
      expect(excerpt?.blocks.slice(...result.blocks).every(({ cited }) => cited)).toBe(true);
    }
  });

  it.each(planted.map((run) => [`${run.name} (${run.planted})`, run] as const))('fails the planted citation in %s', async (_, run) => {
    const { outcomes } = await replay(run);
    expect(run.expect.some((value) => value !== 'ok')).toBe(true);
    expect(outcomes).toEqual(run.expect);
  });

  it('plants a wrong block range, a result never retrieved, a document out of scope and a changed number', () => {
    const reasons = new Set(planted.flatMap((run) => run.expect.filter((value) => value !== 'ok')));
    expect([...reasons].sort()).toEqual(['blocks', 'index', 'quote', 'scope', 'text']);
  });
});
