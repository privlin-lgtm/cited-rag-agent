import { memo } from 'react';
import type { Notice } from '../lib/notice';
import { passages, type RunState } from '../lib/run-state';
import { AnswerPanel } from './answer-panel';
import { ExcerptsPanel } from './excerpts-panel';
import { Timeline } from './timeline';

export type EarlierQuestion = { question: string; run: RunState; problem?: Notice };

export const EarlierQuestions = memo(function EarlierQuestions({ earlier }: { earlier: EarlierQuestion[] }) {
  if (earlier.length === 0) return null;
  return (
    <section aria-label="Earlier questions" className="mb-8 border-b border-zinc-200 pb-8 dark:border-zinc-800">
      <div className="mb-4 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-zinc-500">Earlier questions</h2>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">Kept on this page until you reload or close it.</p>
        <a className="text-xs text-indigo-700 underline underline-offset-2 dark:text-indigo-300" href="#question">
          Go to the question box
        </a>
      </div>
      <ol className="space-y-8">
        {earlier.map(({ question, run, problem }, i) => (
          <li key={i} id={`question-${i + 1}`} className="grid scroll-mt-4 gap-4 border-t border-zinc-200 pt-6 first:border-t-0 first:pt-0 lg:grid-cols-[17rem_minmax(0,1fr)_22rem] lg:gap-8 dark:border-zinc-800">
            <h3 className="min-w-0 break-words font-medium">
              <span className="block text-xs font-normal text-zinc-500">Question {i + 1}</span>
              <span className="whitespace-pre-wrap">{question}</span>
            </h3>
            <div className="min-w-0 space-y-4">
              <AnswerPanel run={run} running={false} problem={problem} earlier={i + 1} />
              <details>
                <summary className="cursor-pointer text-xs text-indigo-700 dark:text-indigo-300">Steps ({run.steps.length})</summary>
                <div className="mt-2">
                  <Timeline steps={run.steps} running={false} answered={Boolean(run.citations)} earlier={i + 1} />
                </div>
              </details>
            </div>
            <div className="min-w-0">
              <ExcerptsPanel {...passages(run)} earlier={i + 1} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
});
