import { z } from 'zod';

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const filename = z.string().regex(/^(?!.*\.\.)[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/);

export const manifestSchema = z.object({
  documents: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        title: z.string().min(1),
        filename,
        kind: z.enum(['pdf', 'md', 'txt']),
        sourceUrl: z.url(),
        licence: z.string().min(1),
        licenceUrl: z.url().optional(),
        attribution: z.string().min(1),
        sha256,
        note: z.string().min(1).optional(),
        supersedes: filename.optional(),
      }),
    )
    .min(1)
    .refine(
      (documents) => documents.every((document) => !document.supersedes || (document.supersedes !== document.filename && documents.some((other) => other.filename === document.supersedes))),
      'supersedes must name another document in the manifest',
    )
    .refine((documents) => {
      const older = new Map(documents.map((document) => [document.filename, document.supersedes]));
      return documents.every(({ filename: start }) => {
        let next = older.get(start);
        for (let step = 0; next && next !== start && step < documents.length; step++) next = older.get(next);
        return next === undefined;
      });
    }, 'supersedes links must not form a circle'),
  licenceFiles: z.array(z.object({ filename, sourceUrl: z.url(), sha256 })),
});

export type Manifest = z.infer<typeof manifestSchema>;
export type ManifestDocument = Manifest['documents'][number];
