import { getResolvedPDFJS } from 'unpdf';
import type { Db } from './db';
import type { Embedder } from './embed';
import { ingestDocument } from './ingest';
import { extract, type Kind, type Part } from './ingest/extract';

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_UPLOAD_PAGES = 40;
export const MAX_UPLOAD_TOKENS = 100_000;
const KINDS: Record<string, Kind> = { md: 'md', pdf: 'pdf', txt: 'txt' };

export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const unreadablePdf = (error: unknown) => {
  if (!(error instanceof Error) || !['InvalidPDFException', 'PasswordException', 'UnknownErrorException'].includes(error.name)) return error;
  if (error.name === 'UnknownErrorException') console.error(JSON.stringify({ event: 'pdf_unreadable', message: error.message }));
  return error.name === 'PasswordException' || /crypt|key length/i.test(error.message)
    ? new UploadError('The PDF is protected by a password or encryption. Upload an unprotected copy.', 422)
    : new UploadError('The PDF could not be read. It may be damaged or incomplete; try saving or downloading it again.', 422);
};

export const uploadFilename = (name: string) => {
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  if (!/^[\w][\w .()-]{0,118}\.(?:md|pdf|txt)$/i.test(base)) throw new UploadError('The file name must be 1 to 120 characters of letters, digits, spaces, dots, dashes or brackets, ending in .md, .pdf or .txt.', 400);
  return base;
};

export const prepareUpload = async (name: string, data: Uint8Array) => {
  const filename = uploadFilename(name);
  const kind = KINDS[filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()];
  if (data.length === 0) throw new UploadError('The file is empty.', 400);
  if (data.length > MAX_UPLOAD_BYTES) throw new UploadError('The file is larger than 4 MB.', 413);
  let parts: Part[];
  try {
    if (kind === 'pdf') {
      const { getDocument } = await getResolvedPDFJS();
      const opening = getDocument({ data: new Uint8Array(data) });
      try {
        const { numPages } = await opening.promise;
        if (numPages > MAX_UPLOAD_PAGES) throw new UploadError(`The PDF has ${numPages} pages; the limit is ${MAX_UPLOAD_PAGES}.`, 413);
      } finally {
        await opening.destroy();
      }
    }
    ({ parts } = await extract(kind, data));
  } catch (error) {
    throw unreadablePdf(error);
  }
  if (!parts.some(({ paragraphs }) => paragraphs.length)) throw new UploadError(kind === 'pdf' ? 'The PDF has no text. It may be scanned; OCR is out of scope.' : 'The file has no text to search.', 422);
  return { filename, kind };
};

export const ingestUpload = async (db: Db, embed: Embedder, sessionId: string, name: string, data: Uint8Array, withinBudget?: (estimatedTokens: number) => Promise<void>) => {
  const { filename, kind } = await prepareUpload(name, data);
  const report = await ingestDocument(db, embed, {
    collection: `upload:${sessionId}`,
    filename,
    kind,
    data,
    beforeEmbed: async (estimatedTokens) => {
      if (estimatedTokens > MAX_UPLOAD_TOKENS)
        throw new UploadError(
          `The file is about ${estimatedTokens.toLocaleString('en-US')} tokens (characters / 4); the limit is ${MAX_UPLOAD_TOKENS.toLocaleString('en-US')} tokens.`,
          413,
        );
      await withinBudget?.(estimatedTokens);
    },
  });
  const [{ id }] = await db.query<{ id: string }>('select id::text as id from documents where collection = $1 and filename = $2', [`upload:${sessionId}`, filename]);
  return { id, filename, kind, report };
};
