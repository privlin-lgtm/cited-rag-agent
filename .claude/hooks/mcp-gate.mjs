import { readFileSync } from 'node:fs';
import { askToMerge, mergeRule } from './merge-check.mjs';

const block = (reason) => {
  console.error(`Blocked: ${reason}`);
  process.exit(2);
};

let name, args;
try {
  const event = JSON.parse(readFileSync(0, 'utf8'));
  name = String(event.tool_name ?? '');
  args = event.tool_input ?? {};
} catch (error) {
  block(`the hook could not read its input (${error.message}).`);
}
const tool = name.split('__').at(-1);
const guarded = new Set(['main', 'master', 'sandbox', 'qa']);
const never = new Set([
  'enable_pr_auto_merge',
  'create_deployment',
  'deploy_to_vercel',
  'request_promote',
  'request_rollback',
  'assign_alias',
  'start_rolling_release',
  'approve_rolling_release_stage',
  'complete_rolling_release',
]);
const branchWrites = new Set(['push_files', 'create_or_update_file', 'delete_file']);
const branch = String(args.branch ?? '').replace(/^refs\/heads\//, '');

if (never.has(tool) || (branchWrites.has(tool) && (!branch || guarded.has(branch)))) {
  block(
    `${tool} is Paul's to run. Deploys, promotions and writes to main, master, sandbox or qa go through a PR. Push a named branch instead.`,
  );
}

const checkMerge = () => {
  if (name !== 'mcp__github__merge_pull_request') block(`merge_pull_request goes only through the GitHub MCP server. ${mergeRule}`);
  if (args.owner !== 'privlin-lgtm' || args.repo !== 'cited-rag-agent') block(`merges outside privlin-lgtm/cited-rag-agent are Paul's. ${mergeRule}`);
  if (args.merge_method !== 'merge') block(`only a merge commit is allowed, never squash or rebase. ${mergeRule}`);
  console.log(askToMerge(args.pullNumber, args.expectedHeadSha));
};

if (tool === 'merge_pull_request') {
  try {
    checkMerge();
  } catch (error) {
    block(`no merge: ${error.message}`);
  }
}
