import { beforeEach, describe, expect, it } from 'vitest';
import type { Embedder } from '../embed';
import { fakeEmbedder } from '../fake-embedder';
import { ingestDocument } from '../ingest';
import { splitSentences } from './sentences';
import { setup, type Fixture } from './test-setup';
import { runTool, tools, type ToolContext } from './tools';

let fixture: Fixture;
const context = (scope: string[], embed: Embedder = fakeEmbedder): ToolContext => ({ db: fixture.db, embed, scope: new Set(scope) });
const blocksOf = (run: Awaited<ReturnType<typeof runTool>>) => run.content.map((block) => block.type);

beforeEach(async () => {
  fixture = await setup();
});

describe('tool definitions', () => {
  it('describe the four tools with object input schemas and no $schema key', () => {
    expect(tools.map(({ name }) => name)).toEqual(['search_documents', 'keyword_search', 'read_neighbours', 'list_documents']);
    for (const tool of tools) {
      expect(tool.input_schema.type).toBe('object');
      expect(tool.input_schema).not.toHaveProperty('$schema');
    }
    const keyword = tools.find(({ name }) => name === 'keyword_search');
    expect(keyword?.description).toContain('All plain terms must appear');
    expect(keyword?.description).toContain('OR');
  });
});

describe('search tools', () => {
  it('return one search_result block per hit, with the chunk as source, the file and locator as title, and sentence blocks as content', async () => {
    const run = await runTool(context(fixture.all), 'search_documents', { query: 'cancel a remittance transfer', k: 2 });
    expect(run.isError).toBe(false);
    expect(blocksOf(run).every((type) => type === 'search_result')).toBe(true);
    const [first] = run.content;
    if (first.type !== 'search_result') throw new Error('expected a search_result block');
    expect(first.source).toMatch(/^chunk:\d+$/);
    expect(first.title).toBe('cancel.md · § Cancellation');
    expect(first.citations).toEqual({ enabled: true });
    expect(first.content.map(({ text }) => text)).toEqual(run.entries[0].blocks);
    expect(run.entries[0].blocks).toEqual(splitSentences(run.entries[0].blocks.join(' ')));
    expect(run.entries).toHaveLength(run.content.length);
    expect(run.entries[0]).toMatchObject({ file: 'cancel.md', locator: '§ Cancellation', documentId: fixture.ids['cancel.md'] });
    expect(run.hits[0]).toMatchObject({ file: 'cancel.md', locator: '§ Cancellation' });
  });

  it('answer an empty result with plain text and no entries', async () => {
    const run = await runTool(context(fixture.all), 'keyword_search', { terms: 'blockchain' });
    expect(run.content).toEqual([{ type: 'text', text: 'No matching passages.' }]);
    expect(run.entries).toEqual([]);
    expect(run.isError).toBe(false);
  });

  it('find a section number with keyword_search', async () => {
    const run = await runTool(context(fixture.all), 'keyword_search', { terms: '1005.33', k: 3 });
    expect(run.hits[0]).toMatchObject({ file: 'rule.txt' });
  });

  it('fall back to keyword search when the embedder fails, and say so', async () => {
    const failing: Embedder = async () => {
      throw new Error('Voyage is down');
    };
    const run = await runTool(context(fixture.all, failing), 'search_documents', { query: 'how long to cancel a remittance transfer?' });
    expect(run.fallback).toBe('keyword');
    expect(run.fallbackReason).toBe('Voyage is down');
    expect(run.hits.length).toBeGreaterThan(0);
    expect(run.hits[0].file).toBe('cancel.md');
  });
});

describe('scope', () => {
  const scoped = () => context([fixture.ids['cancel.md']]);

  it('rejects document_ids that are all outside the scope, without searching', async () => {
    const run = await runTool(scoped(), 'search_documents', { query: 'settlement windows', document_ids: [fixture.ids['settlement.md']] });
    expect(run.isError).toBe(true);
    expect(run.error).toContain('None of the requested document_ids are in scope');
    expect(run.entries).toEqual([]);
    expect(run.hits).toEqual([]);
  });

  it('narrows a mixed list to the ids in scope and reports the effective list', async () => {
    const run = await runTool(scoped(), 'search_documents', { query: 'remittance', k: 10, document_ids: [fixture.ids['cancel.md'], fixture.ids['settlement.md']] });
    expect(run.isError).toBe(false);
    expect(new Set(run.hits.map(({ file }) => file))).toEqual(new Set(['cancel.md']));
    expect(run.input).toMatchObject({ document_ids: [fixture.ids['cancel.md']] });
  });

  it('drops a malformed id', async () => {
    const run = await runTool(scoped(), 'keyword_search', { terms: 'remittance', document_ids: ['not-a-uuid'] });
    expect(run.isError).toBe(true);
    const mixed = await runTool(scoped(), 'keyword_search', { terms: 'remittance', document_ids: ['not-a-uuid', fixture.ids['cancel.md']] });
    expect(mixed.hits.length).toBeGreaterThan(0);
  });

  it('searches the whole scope, and nothing more, for an empty or omitted list', async () => {
    for (const document_ids of [undefined, []]) {
      const run = await runTool(scoped(), 'search_documents', { query: 'settlement windows net positions', k: 10, document_ids });
      expect(run.isError).toBe(false);
      expect(new Set(run.hits.map(({ file }) => file))).toEqual(new Set(['cancel.md']));
    }
  });

  it('keeps read_neighbours inside the scope', async () => {
    const [settlement] = await fixture.db.query<{ id: string }>('select id::text as id from chunks where document_id = $1::uuid', [fixture.ids['settlement.md']]);
    const outside = await runTool(scoped(), 'read_neighbours', { chunk_id: settlement.id });
    expect(outside.content).toEqual([{ type: 'text', text: 'No matching passages.' }]);
    expect(outside.isError).toBe(false);
  });

  it('lists only the documents in scope', async () => {
    const run = await runTool(scoped(), 'list_documents', {});
    const [block] = run.content;
    if (block.type !== 'text') throw new Error('expected text');
    expect(block.text).toContain(fixture.ids['cancel.md']);
    expect(block.text).not.toContain(fixture.ids['settlement.md']);
    expect(await runTool(context([]), 'list_documents', {})).toMatchObject({ content: [{ type: 'text', text: 'No documents are in scope.' }] });
  });
});

describe('sections', () => {
  const add = async (filename: string, text: string, supersedes?: string) => {
    await ingestDocument(fixture.db, fakeEmbedder, { collection: 'sections', filename, kind: 'txt', data: new TextEncoder().encode(text), supersedes });
    return (await fixture.db.query<{ id: string }>("select id::text as id from documents where collection = 'sections' and filename = $1", [filename]))[0].id;
  };
  const filler = (word: string) => `${word} `.repeat(120).trim();
  const law = `§ 1.1 Refunds\n\n(a) Zebra refunds are due. ${filler('alpha')}\n\n(b) Except when the zebra left. ${filler('beta')}\n\n§ 1.2 Records\n\nKeep zebra papers. ${filler('gamma')}`;

  it('sends the whole section of a hit once, in order, scoring only the passage that matched', async () => {
    const id = await add('law.txt', law);
    const run = await runTool(context([id]), 'keyword_search', { terms: 'zebra refunds' });
    expect(run.entries.map(({ locator }) => locator)).toEqual(['lines 1–3', 'lines 5–5']);
    expect(run.entries.map(({ score }) => score === null)).toEqual([false, true]);
    expect(run.hits).toHaveLength(1);
    expect(run.content.map((block) => block.type === 'search_result' && block.title)).toEqual(['law.txt · lines 1–3 · § 1.1 Refunds', 'law.txt · lines 5–5 · § 1.1 Refunds']);
    const both = await runTool(context([id]), 'keyword_search', { terms: 'zebra', k: 2 });
    expect(both.hits).toHaveLength(2);
    expect(new Set(both.entries.map(({ chunkId }) => chunkId)).size).toBe(both.entries.length);
    expect(both.entries).toHaveLength(3);
  });

  it('finds a later passage of a section by the words of its heading', async () => {
    const id = await add('law.txt', law);
    const run = await runTool(context([id]), 'keyword_search', { terms: '"1.1" beta' });
    expect(run.hits.map(({ locator }) => locator)).toEqual(['lines 5–5']);
  });

  it('reads the next section from read_neighbours', async () => {
    const id = await add('law.txt', law);
    const [first] = await fixture.db.query<{ id: string }>('select id::text as id from chunks where document_id = $1::uuid order by ord limit 1', [id]);
    const run = await runTool(context([id]), 'read_neighbours', { chunk_id: first.id });
    expect(run.entries.map(({ blocks }) => blocks[0])).toEqual(['§ 1.2 Records']);
  });

  it('still reads and searches passages stored before sections existed', async () => {
    const id = await add('law.txt', law);
    await fixture.db.query('update chunks set parent = null, section = null where document_id = $1::uuid', [id]);
    const run = await runTool(context([id]), 'keyword_search', { terms: 'zebra refunds' });
    expect(run.content.map((block) => block.type === 'search_result' && block.title)).toEqual(['law.txt · lines 1–3']);
    const next = await runTool(context([id]), 'read_neighbours', { chunk_id: run.entries[0].chunkId });
    expect(next.entries.map(({ locator }) => locator)).toEqual(['lines 5–5']);
  });

  it('leaves a replaced document out unless it is asked for or its replacement is out of scope', async () => {
    const [old, current] = [await add('fees-2019.txt', 'The zebra fee is ten.'), await add('fees-2020.txt', 'The zebra fee is twelve.', 'fees-2019.txt')];
    const files = async (scope: string[], input: object) => (await runTool(context(scope), 'keyword_search', { terms: 'zebra', ...input })).entries.map(({ file }) => file);
    expect(await files([old, current], {})).toEqual(['fees-2020.txt']);
    expect(await files([old, current], { document_ids: [old] })).toEqual(['fees-2019.txt']);
    expect(await files([old], {})).toEqual(['fees-2019.txt']);
    const [list] = (await runTool(context([old, current]), 'list_documents', {})).content;
    expect(list.type === 'text' && list.text.split('\n').map((line) => line.includes('replaced by fees-2020.txt'))).toEqual([true, false]);
  });
});

describe('read_neighbours', () => {
  it('returns the passages around a chunk, without the chunk itself, as search results with no score', async () => {
    const [first] = await fixture.db.query<{ id: string }>('select id::text as id from chunks where document_id = $1::uuid order by ord limit 1', [fixture.ids['cancel.md']]);
    const run = await runTool(context(fixture.all), 'read_neighbours', { chunk_id: first.id, before: 0, after: 2 });
    expect(run.entries.map(({ locator }) => locator)).toEqual(['§ Errors']);
    expect(run.entries[0].score).toBeNull();
    expect(run.entries.every(({ chunkId }) => chunkId !== first.id)).toBe(true);
  });
});

describe('bad calls', () => {
  it('answer an unknown tool and invalid input with an error result instead of throwing', async () => {
    const unknown = await runTool(context(fixture.all), 'drop_tables', {});
    expect(unknown).toMatchObject({ isError: true });
    expect(unknown.error).toContain('Unknown tool "drop_tables"');
    const invalid = await runTool(context(fixture.all), 'search_documents', { query: 'x', k: 50 });
    expect(invalid.isError).toBe(true);
    expect(invalid.error).toContain('Invalid input for search_documents');
    const badChunk = await runTool(context(fixture.all), 'read_neighbours', { chunk_id: '1; drop table chunks' });
    expect(badChunk.isError).toBe(true);
  });
});

describe('read-only tools', () => {
  const snapshot = async () => {
    const tables = await fixture.db.query<{ name: string }>("select table_name as name from information_schema.tables where table_schema = 'public' order by table_name");
    const rows: Record<string, string> = {};
    for (const { name } of tables)
      rows[name] = (await fixture.db.query<{ rows: string }>(`select coalesce(json_agg(t order by t::text), '[]')::text as rows from "${name}" t`))[0].rows;
    return rows;
  };

  it('leaves every table unchanged after each of the four tools, the keyword fallback and the error paths', async () => {
    const before = await snapshot();
    expect(Object.keys(before)).toEqual(expect.arrayContaining(['chunks', 'documents', 'usage_windows']));
    expect(JSON.parse(before.chunks).length).toBeGreaterThan(0);
    const [chunk] = await fixture.db.query<{ id: string }>('select id::text as id from chunks order by id limit 1');
    const failing: Embedder = async () => {
      throw new Error('Voyage is down');
    };
    const calls: [ToolContext, string, unknown][] = [
      [context(fixture.all), 'search_documents', { query: 'cancel a remittance transfer', k: 10 }],
      [context(fixture.all, failing), 'search_documents', { query: 'cancel a remittance transfer' }],
      [context(fixture.all), 'keyword_search', { terms: '1005.33 OR authentication', k: 10 }],
      [context(fixture.all), 'read_neighbours', { chunk_id: chunk.id, before: 2, after: 2 }],
      [context(fixture.all), 'list_documents', {}],
      [context([fixture.ids['cancel.md']]), 'search_documents', { query: 'x', document_ids: [fixture.ids['settlement.md']] }],
      [context(fixture.all), 'drop_tables', {}],
    ];
    for (const [ctx, name, input] of calls) {
      await runTool(ctx, name, input);
      expect(await snapshot(), name).toEqual(before);
    }
  });
});
