import type { SearchResultBlockParam, TextBlockParam, Tool } from '@anthropic-ai/sdk/resources/messages';
import { z } from 'zod';
import type { Db } from '../db';
import { titleOf } from '../documents';
import type { Embedder } from '../embed';
import { keywordSections, semanticSections, wholeSections, type Hit, type Passage } from '../search';
import type { SentResult } from './citations';
import { splitSentences } from './sentences';

const documentIds = z.array(z.string()).optional().describe('Restrict the search to these document ids from list_documents. Omit to search every document in scope.');
const k = z.int().min(1).max(10).default(5).describe('How many results to return, 1 to 10. Each result is a section, sent as one or more passages.');

export const inputs = {
  search_documents: z.object({
    query: z.string().min(1).max(500).describe('A natural-language description of the passage you need, in the documents\' own terms.'),
    k,
    document_ids: documentIds,
  }),
  keyword_search: z.object({
    terms: z.string().min(1).max(200).describe('One to three exact terms or a quoted phrase, such as "§ 1005.33" or "strong customer authentication". Every plain term must appear in a passage; write OR between alternatives.'),
    k,
    document_ids: documentIds,
  }),
  read_neighbours: z.object({
    chunk_id: z.string().regex(/^\d{1,18}$/).describe('The number after "chunk:" in a search result source.'),
    before: z.int().min(0).max(2).default(1).describe('Sections to read before it, 0 to 2.'),
    after: z.int().min(0).max(2).default(1).describe('Sections to read after it, 0 to 2.'),
  }),
  list_documents: z.object({}),
};

export type ToolName = keyof typeof inputs;

const descriptions: Record<ToolName, string> = {
  search_documents: 'Semantic search over the documents in scope. Use it for questions in plain language. Returns the best matches with their file and location, each with the rest of its section, so that conditions and exceptions stay with their rule. A document that a newer version replaces is left out unless you name it in document_ids.',
  keyword_search: 'Exact-term search over the documents in scope, for section numbers, defined terms and phrases. All plain terms must appear, so send one to three exact terms or a quoted phrase, and write OR between alternatives.',
  read_neighbours: 'Read the sections just before and after the section a passage belongs to, when a search result is cut off. Pass the chunk id from the result source.',
  list_documents: 'List the documents in scope with their ids, titles and sizes.',
};

export const tools: Tool[] = (Object.keys(inputs) as ToolName[]).map((name) => ({
  name,
  description: descriptions[name],
  input_schema: JSON.parse(JSON.stringify(z.toJSONSchema(inputs[name], { io: 'input' }), (key, value) => (key === '$schema' ? undefined : value))),
}));

export type ToolContext = { db: Db; embed: Embedder; scope: ReadonlySet<string> };

export type ToolRun = {
  content: (SearchResultBlockParam | TextBlockParam)[];
  entries: Omit<SentResult, 'index' | 'round'>[];
  hits: { file: string; locator: string; score: number | null }[];
  input: unknown;
  isError: boolean;
  fallback?: 'keyword';
  fallbackReason?: string;
  error?: string;
};

const text = (value: string): TextBlockParam => ({ type: 'text', text: value });

const failed = (input: unknown, message: string): ToolRun => ({ content: [text(message)], entries: [], hits: [], input, isError: true, error: message });

const titleFor = ({ filename, locator, section }: Passage) => [filename, locator, ...(section && locator !== `§ ${section}` ? [section] : [])].join(' · ');

export const asRun = (input: unknown, found: Passage[], extra: Partial<ToolRun> = {}): ToolRun => {
  const usable = found.map((hit) => ({ hit, blocks: splitSentences(hit.content) })).filter(({ blocks }) => blocks.length);
  return {
    content: usable.length
      ? usable.map(({ hit, blocks }) => ({
          type: 'search_result' as const,
          source: `chunk:${hit.id}`,
          title: titleFor(hit),
          content: blocks.map(text),
          citations: { enabled: true },
        }))
      : [text('No matching passages.')],
    entries: usable.map(({ hit, blocks }) => ({ chunkId: hit.id, documentId: hit.documentId, file: hit.filename, locator: hit.locator, score: hit.score, blocks })),
    hits: (usable.some(({ hit }) => hit.score !== null) ? usable.filter(({ hit }) => hit.score !== null) : usable).map(({ hit }) => ({ file: hit.filename, locator: hit.locator, score: hit.score })),
    input,
    isError: false,
    ...extra,
  };
};

const newestIds = async (db: Db, scope: ReadonlySet<string>) => {
  const old = await db.query<{ id: string }>(
    `select d.id::text as id from documents d join documents newer on newer.collection = d.collection and newer.supersedes = d.filename
     where d.id::text in (select jsonb_array_elements_text($1::text::jsonb)) and newer.id::text in (select jsonb_array_elements_text($1::text::jsonb))`,
    [JSON.stringify([...scope])],
  );
  const superseded = new Set(old.map(({ id }) => id));
  return [...scope].filter((id) => !superseded.has(id));
};
const NOT_IN_SCOPE = 'None of the requested document_ids are in scope. Call list_documents to see the ids you can use.';

export const orQuery = (query: string) => (query.match(/[\p{L}\p{N}][\p{L}\p{N}.§-]{2,}/gu) ?? []).join(' or ');

export const runTool = async ({ db, embed, scope }: ToolContext, name: string, rawInput: unknown): Promise<ToolRun> => {
  if (!(name in inputs)) return failed(rawInput, `Unknown tool "${name}". Use search_documents, keyword_search, read_neighbours or list_documents.`);
  const parsed = inputs[name as ToolName].safeParse(rawInput);
  if (!parsed.success) return failed(rawInput, `Invalid input for ${name}: ${parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'} ${issue.message}`).join('; ')}`);

  if (name === 'search_documents' || name === 'keyword_search') {
    const args = parsed.data as { query?: string; terms?: string; k: number; document_ids?: string[] };
    const ids = args.document_ids?.length ? args.document_ids.filter((id) => scope.has(id)) : await newestIds(db, scope);
    const input = { ...args, document_ids: args.document_ids?.length ? ids : undefined };
    if (args.document_ids?.length && !ids.length) return failed(input, NOT_IN_SCOPE);
    if (name === 'keyword_search') return asRun(input, await wholeSections(db, await keywordSections(db, args.terms ?? '', { k: args.k, documentIds: ids })));
    let fallbackReason = '';
    const embedded = await embed([args.query ?? ''], 'query').then(
      (result) => result,
      (error: unknown) => {
        fallbackReason = error instanceof Error ? error.message : String(error);
        return null;
      },
    );
    return embedded
      ? asRun(input, await wholeSections(db, await semanticSections(db, embedded.embeddings[0], { k: args.k, documentIds: ids })))
      : asRun(input, await wholeSections(db, await keywordSections(db, orQuery(args.query ?? ''), { k: args.k, documentIds: ids })), { fallback: 'keyword', fallbackReason });
  }

  if (name === 'read_neighbours') {
    const args = parsed.data as { chunk_id: string; before: number; after: number };
    const rows = await db.query<Hit & { ord: number }>(
      `with origin as (select document_id, ord, parent from chunks where id = $1::bigint)
       select c.id::text as id, c.document_id::text as "documentId", d.filename, c.locator, c.content, c.section, c.parent, c.ord
       from origin o join chunks c on c.document_id = o.document_id join documents d on d.id = c.document_id
       where case when o.parent is null
               then c.id <> $1::bigint and c.ord between o.ord - $2::int and o.ord + $3::int
               else c.parent <> o.parent and c.parent between o.parent - $2::int and o.parent + $3::int
             end
         and c.document_id::text in (select jsonb_array_elements_text($4::text::jsonb))
       order by c.ord`,
      [args.chunk_id, args.before, args.after, JSON.stringify([...scope])],
    );
    return asRun(args, rows.map((row) => ({ ...row, score: null })));
  }

  const rows = await db.query<{ id: string; collection: string; filename: string; kind: string; chunks: number; replacedBy: string | null }>(
    `select d.id::text as id, d.collection, d.filename, d.kind, count(c.id)::int as chunks,
            (select min(n.filename) from documents n
             where n.collection = d.collection and n.supersedes = d.filename and n.id::text in (select jsonb_array_elements_text($1::text::jsonb))) as "replacedBy"
     from documents d left join chunks c on c.document_id = d.id
     where d.id::text in (select jsonb_array_elements_text($1::text::jsonb))
     group by d.id order by d.filename`,
    [JSON.stringify([...scope])],
  );
  const nameOf = (collection: string, filename: string) => (collection === 'corpus' ? titleOf(filename) : filename);
  return {
    content: [text(rows.length ? rows.map((row) => `${row.id} · ${nameOf(row.collection, row.filename)} · ${row.kind} · ${row.chunks} passages${row.replacedBy ? ` · replaced by ${nameOf(row.collection, row.replacedBy)}` : ''}`).join('\n') : 'No documents are in scope.')],
    entries: [],
    hits: [],
    input: {},
    isError: false,
  };
};
