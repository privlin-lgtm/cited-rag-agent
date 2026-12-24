import type { Db } from './db';

export type Hit = { id: string; documentId: string; filename: string; locator: string; content: string; section: string | null; parent: number | null; score: number };
export type Passage = Omit<Hit, 'score'> & { score: number | null };
export type SearchOptions = { k?: number; documentIds: string[] };

export const SEMANTIC_SQL = `with relaxed as materialized (
    select c.id, c.embedding <=> $1::vector as distance
    from chunks c
    where c.document_id::text in (select jsonb_array_elements_text($3::text::jsonb))
    order by c.embedding <=> $1::vector
    limit $2
  )
  select c.id::text as id, c.document_id::text as "documentId", d.filename, c.locator, c.content, c.section, c.parent, 1 - r.distance as score
  from relaxed r
  join chunks c on c.id = r.id
  join documents d on d.id = c.document_id
  order by r.distance + 0`;

export const semanticSearch = async (db: Db, embedding: number[], { k = 5, documentIds }: SearchOptions): Promise<Hit[]> =>
  documentIds.length
    ? db.transaction(async (tx) => {
        await tx.query("select set_config('hnsw.iterative_scan', 'relaxed_order', true)");
        return tx.query<Hit>(SEMANTIC_SQL, [`[${embedding.join(',')}]`, k, JSON.stringify(documentIds)]);
      })
    : [];

export const keywordSearch = async (db: Db, terms: string, { k = 5, documentIds }: SearchOptions): Promise<Hit[]> =>
  documentIds.length
    ? db.query<Hit>(
        `select c.id::text as id, c.document_id::text as "documentId", d.filename, c.locator, c.content, c.section, c.parent, ts_rank_cd(c.section_tsv, q)::float8 as score
         from chunks c
         join documents d on d.id = c.document_id,
         websearch_to_tsquery('english', $1) q
         where c.section_tsv @@ q and d.id::text in (select jsonb_array_elements_text($3::text::jsonb))
         order by score desc, c.id
         limit $2`,
        [terms, k, JSON.stringify(documentIds)],
      )
    : [];

const CANDIDATES_PER_RESULT = 5;

export const bestPerSection = (hits: Hit[], k: number) => {
  const seen = new Set<string>();
  return hits
    .filter(({ documentId, parent }) => {
      if (parent === null) return true;
      const key = `${documentId}:${parent}`;
      return !seen.has(key) && seen.add(key);
    })
    .slice(0, k);
};

export const semanticSections = async (db: Db, embedding: number[], { k = 5, documentIds }: SearchOptions) =>
  bestPerSection(await semanticSearch(db, embedding, { k: k * CANDIDATES_PER_RESULT, documentIds }), k);

export const keywordSections = async (db: Db, terms: string, { k = 5, documentIds }: SearchOptions) =>
  bestPerSection(await keywordSearch(db, terms, { k: k * CANDIDATES_PER_RESULT, documentIds }), k);

export const wholeSections = async (db: Db, hits: Hit[]): Promise<Passage[]> => {
  const wanted = hits.filter(({ parent }) => parent !== null).map(({ documentId, parent }) => ({ documentId, parent }));
  const rows = wanted.length
    ? await db.query<Omit<Hit, 'score'>>(
        `select c.id::text as id, c.document_id::text as "documentId", d.filename, c.locator, c.content, c.section, c.parent
         from jsonb_array_elements($1::text::jsonb) w
         join chunks c on c.document_id = (w->>'documentId')::uuid and c.parent = (w->>'parent')::int
         join documents d on d.id = c.document_id
         order by c.document_id, c.ord`,
        [JSON.stringify(wanted)],
      )
    : [];
  return hits.flatMap((hit): Passage[] =>
    hit.parent === null
      ? [hit]
      : rows.filter(({ documentId, parent }) => documentId === hit.documentId && parent === hit.parent).map((row) => ({ ...row, score: row.id === hit.id ? hit.score : null })),
  );
};
