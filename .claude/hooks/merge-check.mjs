import { spawnSync } from 'node:child_process';

export const mergeRule =
  'An agent merges a PR in privlin-lgtm/cited-rag-agent only with a merge commit pinned to its head: into sandbox once it is reviewed, verified, fixed and green, unless it changes evals/threshold.json; that one, or any PR into another branch, only after Paul writes in the thread that this PR may be merged.';

export const askToMerge = (number, sha) => {
  if (!Number.isInteger(number) || number < 1) throw new Error(`the PR number must be a positive integer. ${mergeRule}`);
  const { status, stdout, error } = spawnSync(
    'gh',
    ['api', `repos/privlin-lgtm/cited-rag-agent/pulls/${number}`, '--jq', '{base: .base.ref, state: .state, draft: .draft, fork: (.head.repo.full_name != .base.repo.full_name), title: .title, head: .head.sha}'],
    { encoding: 'utf8' },
  );
  if (error || status !== 0) throw new Error(`could not read PR #${number} with gh api. Paul merges it himself.`);
  const pr = JSON.parse(stdout);
  if (typeof pr !== 'object' || pr === null || !/^[0-9a-f]{40}$/.test(pr.head) || typeof pr.base !== 'string' || !pr.base)
    throw new Error(`gh api gave no PR details for #${number}. Paul merges it himself.`);
  if (pr.state !== 'open') throw new Error(`PR #${number} is ${pr.state}, not open.`);
  if (pr.draft) throw new Error(`PR #${number} is a draft. Mark it ready for review first.`);
  if (pr.fork) throw new Error(`PR #${number} comes from a fork. Paul merges it himself.`);
  if (sha !== pr.head) throw new Error(`the pinned head must be PR #${number}'s head commit ${pr.head}, so GitHub refuses the merge if the PR moves after Paul approves.`);
  const base = pr.base.replace(/[^\w./-]/g, '').slice(0, 60);

  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `Merge PR #${number} into ${base} with a merge commit, pinned to head ${pr.head}? ${base === 'sandbox' ? `Approve if the Claude review and verifier ran, their fixes are in and every check is green at ${pr.head.slice(0, 7)}. If it changes evals/threshold.json, approve only if you also said in the thread that PR #${number} may be merged.` : `Approve only if you said in the thread that PR #${number} may be merged and it had no newer commits than ${pr.head.slice(0, 7)}.`} Title: ${String(pr.title).replace(/[\p{C}\p{Zl}\p{Zp}"]/gu, '').slice(0, 80)}`,
    },
  });
};
