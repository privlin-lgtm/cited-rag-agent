import type { Excerpt } from '../lib/agent/citations';
import { inlineMarkdown } from '../lib/inline-markdown';
import { excerptId, type CitationsEvent } from '../lib/run-state';
import { Badge } from './ui/badge';

const DANGLING = new RegExp(
  `^(?:[\\s#>*_"'“‘(\\[\`•+-]|\\d{1,3}[.)]\\s|[a-z][.)]\\s)*(?:${[
    'this', 'these', 'that', 'those', 'it', 'its', 'they', 'them', 'their', 'such', 'however', 'but', 'and', 'so', 'also', 'then', 'thus', 'hence',
    'therefore', 'moreover', 'furthermore', 'nevertheless', 'nonetheless', 'otherwise', 'instead', 'consequently', 'accordingly', 'likewise',
    'similarly', 'additionally', 'for example', 'for instance', 'in addition', 'in this case', 'in that case', 'as a result', 'if so', 'if not',
    'even so', 'by contrast', 'in contrast', 'on the other hand',
  ]
    .map((cue) => `[${cue[0]}${cue[0].toUpperCase()}]${cue.slice(1)}`)
    .join('|')})(?![\\w/-])`,
);
const MARK = 'rounded bg-yellow-200 px-0.5 text-zinc-900 dark:bg-yellow-500/40 dark:text-zinc-50';

const Rendered = ({ text }: { text: string }) =>
  inlineMarkdown(text).map((part, i) =>
    part.kind === 'bold' ? (
      <strong key={i}>{part.text}</strong>
    ) : part.kind === 'code' ? (
      <code key={i} className="rounded bg-zinc-100 px-1 font-mono text-[0.9em] dark:bg-zinc-800">
        {part.text}
      </code>
    ) : part.kind === 'sup' ? (
      <sup key={i}>{part.text}</sup>
    ) : part.kind === 'br' ? (
      <br key={i} />
    ) : (
      part.text
    ),
  );

export const ExcerptsPanel = ({ excerpts, noAnswer, citations, earlier }: { excerpts: Excerpt[]; noAnswer: boolean; citations?: CitationsEvent; earlier?: number }) => {
  const Heading = earlier ? 'h4' : 'h2';
  return (
    <section aria-label={earlier ? `Excerpts for question ${earlier}` : 'Excerpts'}>
      <Heading className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-500">{noAnswer ? 'Retrieved passages (no answer generated)' : 'Excerpts'}</Heading>
      {excerpts.length === 0 && (
        <p className="text-sm text-zinc-500">
          {noAnswer
            ? 'No passage to show. The steps list what any search found.'
            : !citations
              ? 'The passages behind each checked citation appear here, with the cited sentences highlighted.'
              : citations.status === 'declined'
                ? 'Claude declined to answer, so there is no excerpt to show.'
                : citations.results.length === 0
                  ? 'This answer cites no passage, so there is no excerpt to show. The steps show any searches that ran.'
                  : "None of this answer's citations passed the check, so no excerpt is shown."}
        </p>
      )}
      <div className="space-y-4">
        {excerpts.map((excerpt) => {
          const body = (text: string) => (/\.md$/i.test(excerpt.file) ? <Rendered text={text} /> : text);
          const kinds = excerpt.blocks.map((block, b) =>
            block.cited ? 'cited' : excerpt.blocks[b + 1]?.cited && DANGLING.test(excerpt.blocks[b + 1].text) ? 'lead' : 'hidden',
          );
          const short = kinds.includes('cited') && kinds.some((kind) => kind !== 'cited');
          const passage = excerpt.blocks.map((block, i) =>
            block.cited ? (
              <mark key={i} className={MARK}>
                {body(block.text)}{' '}
              </mark>
            ) : (
              <span key={i}>{body(block.text)} </span>
            ),
          );
          const snippet = excerpt.blocks.flatMap((block, i) =>
            kinds[i] === 'cited'
              ? [
                  <mark key={i} className={MARK}>
                    {body(block.text)}{' '}
                  </mark>,
                ]
              : kinds[i] === 'lead'
                ? [
                    <span key={i} className="text-zinc-500 dark:text-zinc-400">
                      {body(block.text)}{' '}
                    </span>,
                  ]
                : i === 0 || kinds[i - 1] !== 'hidden'
                  ? [
                      <span key={i} className="select-none text-zinc-500 dark:text-zinc-400">
                        …{' '}
                      </span>,
                    ]
                  : [],
          );
          const pdfPage = excerpt.locator.match(/^p\. (\d+)$/)?.[1];
          return (
            <article key={excerpt.chunkId} id={excerptId(excerpt.n, earlier)} className="scroll-mt-4 rounded-lg border border-zinc-200 p-3 text-sm target:border-indigo-500 target:ring-2 target:ring-indigo-500/30 dark:border-zinc-800">
              <header className="mb-2 flex flex-wrap items-center gap-2">
                <Badge>{excerpt.n}</Badge>
                <span className="min-w-0 break-words font-medium">{excerpt.file}</span>
                <span className="text-zinc-500">{excerpt.locator}</span>
                {excerpt.sourceUrl && (
                  <a className="ml-auto text-xs text-indigo-700 underline underline-offset-2 dark:text-indigo-300" href={excerpt.sourceUrl + (pdfPage ? `#page=${pdfPage}` : '')} target="_blank" rel="noopener noreferrer">
                    Open source
                  </a>
                )}
              </header>
              {short ? (
                <>
                  <p className="leading-relaxed text-zinc-700 dark:text-zinc-300 [:has(>details[open])>&]:hidden">{snippet}</p>
                  <details className="group mt-2">
                    <summary className="cursor-pointer text-xs text-indigo-700 dark:text-indigo-300">
                      <span className="group-open:hidden">Show whole passage</span>
                      <span className="hidden group-open:inline">Hide whole passage</span>
                    </summary>
                    <p className="mt-2 leading-relaxed text-zinc-700 dark:text-zinc-300">{passage}</p>
                  </details>
                </>
              ) : (
                <p className="leading-relaxed text-zinc-700 dark:text-zinc-300">{passage}</p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
};
