import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { corpusDir, loadManifest, readCorpusFile } from '../lib/corpus';
import { postgresDb, type Db } from '../lib/db';
import { createEmbedder, type Embedder } from '../lib/embed';
import { ingestDocument, type IngestReport } from '../lib/ingest';

export type CorpusReport = { filename: string } & (IngestReport | { status: 'unlisted' | 'removed'; chunks: number });

export const documentsNotIn = (db: Db, collection: string, filenames: string[]) =>
  db.query<{ filename: string; chunks: number }>(
    `select d.filename, (select count(*) from chunks c where c.document_id = d.id)::int as chunks
     from documents d
     where d.collection = $1 and d.filename not in (select jsonb_array_elements_text($2::text::jsonb))
     order by d.filename`,
    [collection, JSON.stringify(filenames)],
  );

export const removeDocuments = (db: Db, collection: string, filenames: string[]) =>
  db.query('delete from documents where collection = $1 and filename in (select jsonb_array_elements_text($2::text::jsonb))', [collection, JSON.stringify(filenames)]);

export const ingestCorpus = async (db: Db, embed: Embedder, onReport?: (report: CorpusReport) => void, { prune = false } = {}) => {
  const { documents } = await loadManifest();
  const dropped = await documentsNotIn(db, 'corpus', documents.map(({ filename }) => filename));
  const names = dropped.map(({ filename }) => filename);
  const committed = names.filter((filename) => existsSync(new URL(`files/${filename}`, corpusDir)));
  if (prune && committed.length) throw new Error(`Nothing was changed. Missing from corpus/manifest.json but still in corpus/files: ${committed.join(', ')}. Restore the manifest entry, or delete the file too.`);
  if (prune && dropped.length > documents.length)
    throw new Error(`Nothing was changed. This manifest would remove ${dropped.length} documents and keep ${documents.length}: ${names.join(', ')}. Check that it is complete and that this is the right database.`);

  const reports: CorpusReport[] = [];
  for (const { filename, kind } of documents) {
    const report = {
      filename,
      ...(await ingestDocument(db, embed, { collection: 'corpus', filename, kind, data: await readCorpusFile(filename) })),
    };
    reports.push(report);
    onReport?.(report);
  }
  if (prune && dropped.length) await removeDocuments(db, 'corpus', names);
  for (const { filename, chunks } of dropped) {
    const report = { filename, status: prune ? ('removed' as const) : ('unlisted' as const), chunks };
    reports.push(report);
    onReport?.(report);
  }
  return reports;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { DATABASE_URL, VOYAGE_API_KEY } = z.object({ DATABASE_URL: z.url(), VOYAGE_API_KEY: z.string().min(1) }).parse(process.env);
  const { values } = parseArgs({ options: { prune: { type: 'boolean', default: false } } });
  const log = (report: CorpusReport) =>
    console.log(
      report.filename.padEnd(62),
      report.status.padEnd(9),
      `pages ${report.status === 'ingested' ? (report.pages ?? '-') : '-'}`.padEnd(9),
      `chunks ${report.chunks}`.padEnd(11),
      report.status === 'ingested' ? `voyage tokens ${report.tokens}` : '',
    );
  const reports = await ingestCorpus(postgresDb(DATABASE_URL), createEmbedder({ apiKey: VOYAGE_API_KEY }), log, values);
  console.log((['ingested', 'skipped', values.prune ? 'removed' : 'unlisted'] as const).map((wanted) => `${reports.filter(({ status }) => status === wanted).length} ${wanted}`).join(', '));
  process.exit(0);
}
