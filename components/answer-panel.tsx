import type { Notice } from '../lib/notice';
import { excerptId, markers, verdict, type RunState, type Verdict } from '../lib/run-state';
import { Badge } from './ui/badge';
import { Prose } from './prose';

const BADGE = { verified: 'license', warning: 'restricted', failed: 'danger', neutral: 'default' } as const satisfies Record<Verdict['tone'], string>;

export const AnswerPanel = ({ run, running, problem, earlier }: { run: RunState; running: boolean; problem?: Notice; earlier?: number }) => {
  const Heading = earlier ? 'h4' : 'h2';
  const { citations, error, excerptsOnly, pending } = run;
  const shown = citations && citations.status !== 'declined' ? { ...citations, ...verdict(citations, run.steps) } : undefined;
  const starts = shown?.segments.map((_, i) => shown.segments.slice(0, i).reduce((sum, { text }) => sum + text.length, 0)) ?? [];
  return (
    <section aria-label={earlier ? `Answer to question ${earlier}` : 'Answer'} aria-live={earlier ? undefined : 'polite'}>
      <Heading className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-500">Answer</Heading>
      {problem && (
        <p
          className={
            problem.limit
              ? 'rounded-lg border border-zinc-300 p-3 text-sm dark:border-zinc-700'
              : 'rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200'
          }
        >
          {problem.message}
        </p>
      )}
      {excerptsOnly && (
        <div className="mt-3 text-sm">
          <Badge variant="restricted">excerpts, not a written answer</Badge>
          <p className="mt-2">
            {excerptsOnly.length > 0
              ? 'Claude did not write an answer. The retrieved passages are the closest matches from one search of the documents, word for word. They may not answer your question.'
              : 'Claude did not write an answer, and one search of the documents found no matching passage.'}
          </p>
        </div>
      )}
      {citations?.status === 'declined' && <p className="rounded-lg border border-zinc-300 p-3 text-sm dark:border-zinc-700">Claude declined to answer this question.</p>}
      {shown && (
        <div>
          <div className="mb-2">
            <Badge variant={BADGE[shown.tone]}>{shown.label}</Badge>
          </div>
          {shown.status === 'cut_off' && (
            <p className="mb-2 text-sm text-amber-900 dark:text-amber-300">
              {shown.stopped ? 'Searching stopped at the spending limit for one question, so this answer' : 'This answer stopped before the end and'} may leave parts of the question out.
            </p>
          )}
          {shown.unsearched && (
            <p className="mb-2 text-sm text-amber-900 dark:text-amber-300">Claude did not search the documents for this answer. Treat it as unverified, including anything it says the documents do or don&apos;t cover.</p>
          )}
          {shown.tone === 'failed' && (
            <p className="mb-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
              This answer has no checked citation. Treat it as unverified.
            </p>
          )}
          <Prose
            className="text-[15px] leading-relaxed"
            pieces={shown.segments.flatMap((segment, i) => {
              const cuts = shown.uncited.map((end) => end - starts[i]).filter((end) => end > 0 && end <= segment.text.length);
              return [
                ...cuts.flatMap((end, c) => [
                  segment.text.slice(cuts[c - 1] ?? 0, end),
                  <Badge key={`${i}-uncited-${c}`} variant="restricted" className="mx-1" title="No passage is cited for this sentence.">
                    no citation
                  </Badge>,
                ]),
                segment.text.slice(cuts.at(-1) ?? 0),
                ...markers(shown, segment.refs).map((marker, j) =>
                  marker.kind === 'checked' ? (
                    <a key={`${i}-${j}`} href={`#${excerptId(marker.n, earlier)}`} className="mx-0.5 align-super text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-300">
                      [{marker.n}]
                    </a>
                  ) : (
                    <Badge key={`${i}-${j}`} variant="danger" className="mx-0.5" title={`The check failed: ${marker.reason}`}>
                      unchecked
                    </Badge>
                  ),
                ),
              ];
            })}
          />
        </div>
      )}
      {!citations && error && (
        <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200">
          <p className="font-medium">No answer generated.</p>
          <p className="mt-1 break-words">{error.message}</p>
          {error.excerpts.length > 0 && <p className="mt-1">The passages retrieved so far are shown beside this.</p>}
        </div>
      )}
      {!citations && !error && !problem && pending && <Prose className="text-[15px] leading-relaxed text-zinc-500" pieces={[pending]} />}
      {!citations && !error && !problem && !pending && running && run.steps.length > 0 && (
        <p className="flex items-center gap-2 text-sm text-zinc-500">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-indigo-500" aria-hidden />
          Reading the passages and writing the answer…
        </p>
      )}
      {!citations && !error && !problem && !pending && !running && <p className="text-sm text-zinc-500">Ask a question to see the answer and its checked citations.</p>}
    </section>
  );
};
