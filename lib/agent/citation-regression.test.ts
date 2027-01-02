import { readFile } from 'node:fs/promises';
import type { TextCitation } from '@anthropic-ai/sdk/resources/messages';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { migrate } from '../../scripts/migrate';
import { loadManifest, readCorpusFile } from '../corpus';
import { pgliteDb, type Db } from '../db';
import { fakeEmbedder } from '../fake-embedder';
import { ingestDocument, INGEST_VERSION } from '../ingest';
import { checkCitations, type CitationCheck, type SentResult } from './citations';
import { splitSentences } from './sentences';

const reasons = ['index', 'blocks', 'chunk', 'scope', 'text'] as const satisfies Extract<CitationCheck, { ok: false }>['reason'][];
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
        sent: z
          .array(
            z.object({
              file: z.string(),
              ord: z.int(),
              locator: z.string(),
              round: z.int(),
              edit: z.object({ block: z.int(), from: z.string(), to: z.string() }).optional(),
            }),
          )
          .min(1),
        content: z.array(z.object({ citations: z.array(citation).optional() })).min(1),
        expect: z.array(z.enum(['ok', ...reasons])),
      }),
    )
    .min(1),
});

const fixture = fixtureSchema.parse(JSON.parse(await readFile(new URL('../fixtures/citation-regression.json', import.meta.url), 'utf8')));

let db: Db;
let ids: Map<string, string>;

beforeAll(async () => {
  db = await pgliteDb();
  await migrate(db);
  const manifest = await loadManifest();
  for (const filename of fixture.documents) {
    const kind = manifest.documents.find((document) => document.filename === filename)?.kind;
    if (!kind) throw new Error(`${filename} is not in corpus/manifest.json`);
    await ingestDocument(db, fakeEmbedder, { collection: 'corpus', filename, kind, data: await readCorpusFile(filename) });
  }
  ids = new Map((await db.query<{ filename: string; id: string }>('select filename, id::text as id from documents')).map(({ filename, id }) => [filename, id]));
}, 60_000);

describe('the offline citation regression set', () => {
  it('was recorded at the current ingest version', () => {
    expect(fixture.ingestVersion, 'the corpus passages changed: record lib/fixtures/citation-regression.json again').toBe(INGEST_VERSION);
  });

  it.each(fixture.runs.map((run) => [run.planted ? `${run.name} (${run.planted})` : run.name, run] as const))('replays %s', async (_, run) => {
    const stored = new Map<string, string[]>();
    const sent: SentResult[] = [];
    for (const entry of run.sent) {
      expect(ids.has(entry.file), `${entry.file} is not in the fixture's documents`).toBe(true);
      const [row] = await db.query<{ id: string; locator: string; content: string }>(
        'select id::text as id, locator, content from chunks where document_id = $1::uuid and ord = $2',
        [ids.get(entry.file), entry.ord],
      );
      expect(row, `${entry.file} has no passage ${entry.ord}`).toBeDefined();
      expect(row.locator, `${entry.file} passage ${entry.ord} moved`).toBe(entry.locator);
      const blocks = splitSentences(row.content);
      stored.set(row.id, [...blocks]);
      if (entry.edit) {
        expect(blocks[entry.edit.block]).toContain(entry.edit.from);
        blocks[entry.edit.block] = blocks[entry.edit.block].replace(entry.edit.from, () => entry.edit!.to);
      }
      sent.push({ index: sent.length, chunkId: row.id, documentId: ids.get(entry.file)!, file: entry.file, locator: entry.locator, score: null, blocks, round: entry.round });
    }
    const scope = new Set([...ids].filter(([filename]) => !run.outOfScope?.includes(filename)).map(([, id]) => id));
    const citations = run.content.flatMap((block) => block.citations ?? []);
    for (const { source, search_result_index: index } of citations) if (sent[index]) expect(source).toBe(`chunk:${sent[index].chunkId}`);
    const { results, excerpts } = await checkCitations(db, sent, scope, citations satisfies TextCitation[], () => null);

    expect(run.planted !== null || run.expect.every((value) => value === 'ok'), 'a run with no plant must pass every citation').toBe(true);
    expect(results.map((result) => (result.ok ? 'ok' : result.reason))).toEqual(run.expect);
    results.forEach((result, i) => {
      if (!result.ok) return;
      const excerpt = excerpts.find(({ n }) => n === result.excerpt);
      expect(excerpt?.blocks.map(({ text }) => text)).toEqual(stored.get(result.chunkId));
      expect(excerpt?.blocks.slice(...result.blocks).every(({ cited }) => cited)).toBe(true);
      if (run.planted !== null) return;
      let from = 0;
      for (const block of stored.get(result.chunkId)!.slice(...result.blocks)) {
        const at = citations[i].cited_text.indexOf(block, from);
        expect(at, `the sentences split differently from the recording: "${block}" is no longer what citation ${i} quoted`).toBeGreaterThanOrEqual(0);
        from = at + block.length;
      }
    });
  });

  it('plants a wrong block range, a result never retrieved, a document out of scope and a changed number', () => {
    const planted = fixture.runs.filter((run) => run.planted !== null);
    expect([...new Set(planted.flatMap((run) => run.expect.filter((value) => value !== 'ok')))].sort()).toEqual(['blocks', 'index', 'scope', 'text']);
  });
});
