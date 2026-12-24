import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { z } from 'zod';
import { loadManifest, readCorpusFile } from '../lib/corpus';
import { pgliteDb, type Db } from '../lib/db';
import { fakeEmbedder } from '../lib/fake-embedder';
import { INGEST_VERSION, ingestDocument, type IngestInput } from '../lib/ingest';
import type { Chunk } from '../lib/ingest/chunk';
import { extract } from '../lib/ingest/extract';
import { migrate } from './migrate';

const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

export type Pipeline = { version: number; extract: typeof extract; ingestDocument: typeof ingestDocument };
export type Source = Pick<IngestInput, 'filename' | 'kind' | 'data'>;
type Passage = Pick<Chunk, 'locator' | 'content'>;
export type Lost = { locators: string[]; content: string; count: number };
export type Stages = { pages: number | null; parts: number; paragraphs: number; chunks: number; tokens: number };
export type DocumentDiff = {
  filename: string;
  base: Stages;
  head: Stages;
  lostInExtraction: Lost[];
  lostInChunking: Lost[];
  changed: { ord: number; base: Passage | null; head: Passage | null }[];
};

export const workingTree: Pipeline = { version: INGEST_VERSION, extract, ingestDocument };

const unpdfVersion = (packageJson: string) => z.object({ dependencies: z.object({ unpdf: z.string() }) }).parse(JSON.parse(packageJson)).dependencies.unpdf;

export const pipelineAt = async (ref: string): Promise<Pipeline & { commit: string; unpdf: string }> => {
  const commit = git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  const dir = await mkdtemp(join(root, '.ingest-diff-'));
  try {
    const files = git('ls-tree', '-r', '-z', '--name-only', commit, 'lib').split('\0').filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
    for (const file of files) {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), git('show', `${commit}:${file}`));
    }
    const load = (file: string) => import(/* @vite-ignore */ pathToFileURL(join(dir, 'lib/ingest', file)).href);
    const [index, extractor] = await Promise.all([load('index.ts'), load('extract.ts')]);
    return { version: index.INGEST_VERSION, extract: extractor.extract, ingestDocument: index.ingestDocument, commit, unpdf: unpdfVersion(git('show', `${commit}:package.json`)) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
const sentences = (text: string) => text.split(/\n|(?<=[.!?])\s+/).map(flat).filter(Boolean);
const joined = (passages: Passage[]) => flat(passages.map(({ content }) => content).join(' '));
const occurrences = (text: string, part: string) => text.split(part).length - 1;

const tally = (passages: Passage[]) => {
  const found = new Map<string, string[]>();
  for (const { locator, content } of passages) for (const sentence of sentences(content)) found.set(sentence, [...(found.get(sentence) ?? []), locator]);
  return found;
};

export const withoutOverlap = (chunks: Passage[]): Passage[] => {
  const split = chunks.map(({ content }) => sentences(content));
  return chunks.map(({ locator }, i) => {
    const samePart = i > 0 && (locator === chunks[i - 1].locator || locator.startsWith('lines '));
    const previous = samePart ? split[i - 1] : [];
    let repeated = Math.min(previous.length, split[i].length);
    while (repeated && !previous.slice(-repeated).every((sentence, k) => sentence === split[i][k])) repeated -= 1;
    return { locator, content: split[i].slice(repeated).join('\n') };
  });
};

export const lostText = (from: Passage[], to: Passage[]): Lost[] => {
  const kept = tally(to);
  const fromText = joined(from);
  const toText = joined(to);
  return [...tally(from)].flatMap(([content, at]) => {
    const still = kept.get(content) ?? [];
    if (still.length >= at.length) return [];
    const count = Math.min(at.length, occurrences(fromText, content) - occurrences(toText, content));
    if (count <= 0) return [];
    const places = [...new Set(at)];
    const times = (list: string[], place: string) => list.filter((locator) => locator === place).length;
    return [{ locators: places.filter((place) => times(still, place) < times(at, place)), content, count }];
  });
};

export const scratchDb = async () => {
  const db = await pgliteDb();
  await migrate(db);
  await db.query('drop index chunks_embedding_idx');
  return db;
};

export const diffIngest = async (db: Db, base: Pipeline, head: Pipeline, documents: Source[], onDiff?: (diff: DocumentDiff) => void) => {
  const run = async (side: string, pipeline: Pipeline, { filename, kind, data }: Source) => {
    const { parts } = await pipeline.extract(kind, data);
    const report = await pipeline.ingestDocument(db, fakeEmbedder, { collection: side, filename, kind, data });
    if (report.status !== 'ingested') throw new Error(`${filename} was ${report.status} on the ${side} side`);
    const chunks = await db.query<Passage>(
      `select c.locator, c.content from chunks c join documents d on d.id = c.document_id
       where d.collection = $1 and d.filename = $2 order by c.ord`,
      [side, filename],
    );
    const paragraphs = parts.flatMap(({ locator, paragraphs }) =>
      paragraphs.map(({ text, lines }) => ({ locator: locator ?? `lines ${lines[0]}–${lines[1]}`, content: text })),
    );
    return { stages: { pages: report.pages, parts: parts.length, paragraphs: paragraphs.length, chunks: chunks.length, tokens: report.tokens }, paragraphs, chunks };
  };
  const diffs: DocumentDiff[] = [];
  for (const document of documents) {
    const old = await run('base', base, document);
    const now = await run('head', head, document);
    const diff = {
      filename: document.filename,
      base: old.stages,
      head: now.stages,
      lostInExtraction: lostText(old.paragraphs, now.paragraphs),
      lostInChunking: lostText(now.paragraphs, withoutOverlap(now.chunks)),
      changed: Array.from({ length: Math.max(old.chunks.length, now.chunks.length) }, (_, ord) => ({ ord, base: old.chunks[ord] ?? null, head: now.chunks[ord] ?? null })).filter(
        (row) => !isDeepStrictEqual(row.base, row.head),
      ),
    };
    diffs.push(diff);
    onDiff?.(diff);
  }
  return diffs;
};

export const hasLoss = ({ base, head, lostInExtraction, lostInChunking }: DocumentDiff) =>
  (head.pages ?? 0) < (base.pages ?? 0) || lostInExtraction.length > 0 || lostInChunking.length > 0;

const clip = (text: string) => flat(text).replace(/^(.{140}).+$/, '$1…');

export const report = ({ filename, base, head, lostInExtraction, lostInChunking, changed }: DocumentDiff, samples: number) => {
  const lost = (label: string, rows: Lost[]) => {
    if (!rows.length) return [];
    const groups = Map.groupBy(rows, ({ content }) => content.replace(/\d+/g, '#'));
    return [
      `  ${label}: ${rows.length}${groups.size < rows.length ? ` (${groups.size} apart from their numbers)` : ''}`,
      ...[...groups.values()].slice(0, samples).flatMap((group) => [
        ...group.slice(0, samples).map(({ locators, content, count }) => {
          const places = `${locators.slice(0, 3).join(' or ')}${locators.length > 3 ? ` or ${locators.length - 3} more` : ''}`;
          return `    ${places}  ${count > 1 ? `(${count}×) ` : ''}${clip(content)}`;
        }),
        ...(group.length > samples ? [`      … ${group.length - samples} more like this with other numbers`] : []),
      ]),
      ...(groups.size > samples ? [`    … ${groups.size - samples} more, shown with a higher --samples`] : []),
    ];
  };
  const row = (sign: string, passage: Passage | null) => `      ${sign} ${passage ? `${passage.locator}  ${clip(passage.content)}` : '(none)'}`;
  return [
    filename,
    ...(Object.keys(base) as (keyof Stages)[]).map((stage) => {
      const [before, after] = [base[stage], head[stage]];
      const change = (after ?? 0) - (before ?? 0);
      return `  ${stage.padEnd(11)}${String(before ?? '-').padStart(7)} → ${String(after ?? '-').padEnd(7)}${change ? ` ${change > 0 ? '+' : ''}${change}` : ''}`.trimEnd();
    }),
    ...lost('text lost in extraction', lostInExtraction),
    ...lost('text lost in chunking', lostInChunking),
    ...(changed.length
      ? [`  chunks changed: ${changed.length}`, ...changed.slice(0, samples).flatMap(({ ord, base, head }) => [`    #${ord}`, row('-', base), row('+', head)])]
      : []),
  ].join('\n');
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { base: { type: 'string', default: 'origin/sandbox' }, samples: { type: 'string', default: '5' } } });
  const { base: ref, samples } = z.object({ base: z.string().min(1), samples: z.coerce.number().int().nonnegative() }).parse(values);
  const base = await pipelineAt(ref);
  console.log(`base ${ref} ${base.commit.slice(0, 7)} (ingest version ${base.version}) → working tree (ingest version ${workingTree.version})\n`);
  const documents = await Promise.all(
    (await loadManifest()).documents.map(async ({ filename, kind }) => ({ filename, kind, data: new Uint8Array(await readCorpusFile(filename)) })),
  );
  const diffs = await diffIngest(await scratchDb(), base, workingTree, documents, (diff) => console.log(`${report(diff, samples)}\n`));
  const changed = diffs.filter(({ changed }) => changed.length);
  const lossy = diffs.filter(hasLoss);
  const unpdf = unpdfVersion(await readFile(join(root, 'package.json'), 'utf8'));
  if (unpdf !== base.unpdf) console.log(`unpdf is ${base.unpdf} at ${ref} and ${unpdf} here: both sides ran with the installed one, so this run cannot show what the unpdf change does`);
  if (changed.length && base.version === workingTree.version) console.log(`INGEST_VERSION is still ${base.version}: databases that hold these documents would skip them and keep the old chunks`);
  console.log(`${diffs.length} documents compared, ${changed.length} changed, ${lossy.length} lost text${lossy.length ? `: ${lossy.map(({ filename }) => filename).join(', ')}` : ''}`);
  process.exit(lossy.length ? 1 : 0);
}
