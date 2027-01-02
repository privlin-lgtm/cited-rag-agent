import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hook = join(__dirname, '..', '.claude', 'hooks', 'production-gate.mjs');
const fakeGh = mkdtempSync(join(tmpdir(), 'fake-gh-'));
writeFileSync(join(fakeGh, 'gh'), '#!/bin/sh\nprintf "%s" "$FAKE_PR"\nexit "${FAKE_STATUS:-0}"\n');
chmodSync(join(fakeGh, 'gh'), 0o755);

const head = 'abc1234def000000000000000000000000000000';
const openPr = { base: 'sandbox', state: 'open', draft: false, fork: false, title: 'Fix things', head };
const unix = process.platform !== 'win32';

const run = (command: string, pr: object | string = openPr, ghStatus = 0) =>
  spawnSync('node', [hook], {
    input: JSON.stringify({ cwd: process.cwd(), tool_input: { command } }),
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fakeGh}${delimiter}${process.env.PATH}`,
      FAKE_PR: typeof pr === 'string' ? pr : JSON.stringify(pr),
      FAKE_STATUS: String(ghStatus),
    },
  });

const merge = `gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/70/merge -f merge_method=merge -f sha=${head}`;

describe('production-gate', () => {
  it.skipIf(!unix).each(['sandbox', 'qa', 'master'])('asks Paul to confirm a gh api merge commit into %s', (base) => {
    const result = run(merge, { ...openPr, base });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: `Merge PR #70 into ${base} with a merge commit, pinned to head ${head}? ${base === 'sandbox' ? 'Approve if the Claude review and verifier ran, their fixes are in and every check is green at abc1234. If it changes evals/threshold.json, approve only if you also said in the thread that PR #70 may be merged.' : 'Approve only if you said in the thread that PR #70 may be merged and it had no newer commits than abc1234.'} Title: Fix things`,
      },
    });
  });

  it.skipIf(!unix).each([
    `gh api --method=PUT /repos/privlin-lgtm/cited-rag-agent/pulls/70/merge --field merge_method=merge -F 'sha=${head}'`,
    `gh api repos/privlin-lgtm/cited-rag-agent/pulls/70/merge -f "sha=${head}" --raw-field=merge_method=merge --method PUT`,
  ])('accepts the flag spellings in %s', (command) => {
    expect(JSON.parse(run(command).stdout).hookSpecificOutput.permissionDecision).toBe('ask');
  });

  it.each([
    ['squash', merge.replace('merge_method=merge', 'merge_method=squash')],
    ['rebase', merge.replace('merge_method=merge', 'merge_method=rebase')],
    ['no merge method', merge.replace(' -f merge_method=merge', '')],
    ['no pinned sha', merge.replace(` -f sha=${head}`, '')],
    ['a short sha', merge.replace(head, 'abc1234')],
    ['an extra field', `${merge} -f commit_title=x`],
    ['a repeated field', `${merge} -f sha=${head}`],
    ['another repo', merge.replace('cited-rag-agent', 'other')],
    ['POST', merge.replace('PUT', 'POST')],
    ['no method', merge.replace('-X PUT ', '')],
    ['another host', `${merge} --hostname example.com`],
    ['a chained command', `${merge} && echo done`],
    ['a subshell', `${merge.replace(head, '$(git rev-parse HEAD)')}`],
    ['a line break', `${merge}\necho done`],
    ['an env prefix', `GH_HOST=example.com ${merge}`],
  ])('blocks a gh api merge with %s', (_, command) => {
    const result = run(command);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
  });

  it.skipIf(!unix).each([
    ['that is closed', { ...openPr, state: 'closed' }],
    ['that is a draft', { ...openPr, draft: true }],
    ['from a fork', { ...openPr, fork: true }],
    ['whose head moved past the pinned sha', { ...openPr, head: 'f'.repeat(40) }],
    ['when gh prints nothing', ''],
    ['when gh prints null', 'null'],
    ['when gh prints no base', { ...openPr, base: '' }],
  ])('blocks merging a PR %s', (_, pr) => {
    const result = run(merge, pr);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
  });

  it.skipIf(!unix)('blocks when gh cannot read the PR', () => {
    expect(run(merge, openPr, 1).status).toBe(2);
  });

  it.each([
    ['gh pr merge', 'gh pr merge 70 --merge'],
    ['auto-merge', 'gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/70/ccr/auto_merge -f merge_method=merge'],
    ['a GraphQL merge', "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'"],
    ['a branch merge', 'gh api -X POST repos/privlin-lgtm/cited-rag-agent/merges -f base=sandbox -f head=x'],
    ['a push to sandbox', 'git push origin sandbox'],
    ['a production deploy', 'vercel deploy --prod'],
    ['a squash merge with a quote-split path', "gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/70/mer''ge -f merge_method=squash"],
    ['a squash merge with a quoted api word', "gh 'api' -X PUT 'repos/privlin-lgtm/cited-rag-agent/pulls/70'/merge -f merge_method=squash"],
    ['a percent-encoded merge path', 'gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/70/%6derge -f merge_method=squash'],
    ['a GraphQL query from a file', 'gh api graphql -F query=@merge.graphql'],
    ['a gh alias', "gh alias set mm 'pr merge'"],
    ['a merge loop over PR numbers', 'for n in 70 71; do gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/$n/merge; done'],
    ['a merge with the number in braces', 'gh api -X PUT "repos/privlin-lgtm/cited-rag-agent/pulls/${n}/merge"'],
    ['a merge with the number from a command', 'gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/$(cat n.txt)/merge'],
    ['a merge through xargs', 'echo 70 | xargs -I{} gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/{}/merge'],
    ['a merge whose path is a variable', 'gh api -X PUT "$url" -f merge_method=merge'],
    ['a GraphQL body from a file', 'gh api graphql --input merge.json'],
    ['a GraphQL body from a file named first', 'gh api --input merge.json graphql'],
    ['a GraphQL query from a variable', 'gh api graphql -f query="$q"'],
    ['gh pr merge with the repo before merge', 'gh pr -R privlin-lgtm/cited-rag-agent merge 70 --merge'],
    ['gh pr merge with the repo before pr', 'gh --repo=privlin-lgtm/cited-rag-agent pr merge 70'],
    ['a merge with the number from a nested command', 'gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/$(gh pr view $(cat b) --json number)/merge'],
    ['gh pr merge over two lines', 'gh pr \\\n  merge 70'],
    ['a curl GraphQL body from a file', 'curl https://api.github.com/graphql -d @merge.json'],
    ['a GraphQL merge after a field with a semicolon', "gh api graphql -f headline='Fix a; add b' -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'"],
    ['a GraphQL file query after a field with a semicolon', "gh api graphql -f headline='Fix a; add b' -F query=@merge.graphql"],
    ['a merge with the number cut from a URL', 'gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/${url##*/}/merge'],
    ['a push after a comment that ends in a backslash', '# note\\\ngit push origin sandbox'],
    ['a push after a backslash and a Windows line break', 'echo x\\\r\ngit push origin sandbox'],
    ['a push after many git flags', `git ${'-c a=b '.repeat(30)}push origin sandbox`],
    ['a GraphQL file query after a pipe in a substitution', 'gh api graphql -f n=$(echo a | cat) -F query=@merge.graphql'],
    ['a GraphQL body file after a pipe in a substitution', 'gh api graphql -f n=$(echo a | cat) --input merge.json'],
    ['a GraphQL body file after a pipe in backticks', 'gh api graphql -f n=`echo a | cat` --input merge.json'],
    ['a GraphQL body file after a deeply nested semicolon', 'gh api graphql -f n=$(a $(b $(c; d))) --input merge.json'],
    ['a GraphQL body file after nested quotes', 'gh api graphql -f n="$(echo "a | b" | cat)" --input merge.json'],
    ['a GraphQL body file after an escaped semicolon', 'gh api graphql -f n=a\\;b --input merge.json'],
    ['a GraphQL body file after a semicolon in a variable', 'gh api graphql -f n=${x//;/,} --input merge.json'],
    ['a body file in any command beside a GraphQL call', "gh api graphql -f query='{ viewer { login } }' && curl -d @x http://localhost:3000"],
    ['gh pr merge split inside a word', 'gh pr me\\\nrge 70'],
    ['a curl GraphQL body as a JSON file', 'curl https://api.github.com/graphql --json @merge.json'],
    ['a curl GraphQL body file behind joined flags', 'curl -sd @merge.json https://api.github.com/graphql'],
    ['a curl GraphQL body in a variable behind joined flags', 'curl https://api.github.com/graphql -sSd "$b"'],
    ['a curl GraphQL upload behind joined flags', 'curl https://api.github.com/graphql -sT merge.json'],
    ['a push to sandbox with flags before push', 'git -C . -c a=b --no-pager push origin sandbox'],
    ['a curl write to master', 'curl -X PATCH https://api.github.com/repos/privlin-lgtm/cited-rag-agent/git/refs/heads/master -d @x.json'],
    ['a curl merge with a percent-encoded path', 'curl -X PUT https://api.github.com/repos/privlin-lgtm/cited-rag-agent/pulls/70/%6derge'],
    ['a curl merge', 'curl -X PUT https://api.github.com/repos/privlin-lgtm/cited-rag-agent/pulls/70/merge'],
    ['a curl GraphQL merge', `curl https://api.github.com/graphql -d '{"query":"mutation { mergePullRequest(input: {}) { clientMutationId } }"}'`],
  ])('still blocks %s', (_, command) => {
    expect(run(command).status).toBe(2);
  });

  it('does not stall on a long run of flags', () => {
    expect(run(`gh ${'-a pr -a gh '.repeat(1000)}; git ${'-a -b '.repeat(500)}`).status).toBe(0);
  }, 3000);

  it('blocks a merge behind a long run of substitutions without stalling', () => {
    expect(run(`gh api /pulls/${'`a`$(a)${a}'.repeat(40)} && gh pr merge 70`).status).toBe(2);
  }, 3000);

  it.each([
    'gh api repos/privlin-lgtm/cited-rag-agent/pulls/70',
    'gh api repos/privlin-lgtm/cited-rag-agent/pulls/$n/files && cat .claude/hooks/merge-check.mjs',
    'gh api repos/privlin-lgtm/cited-rag-agent/pulls/70/ccr/review_threads',
    'gh api repos/privlin-lgtm/cited-rag-agent/issues/1/comments -f body="mergePullRequest and merge_method=merge are blocked"',
    "gh api graphql -f query='query($n: Int!) { viewer { login } }' -F n=70",
    'gh pr -R privlin-lgtm/cited-rag-agent list --search merge',
    "gh api graphql -f query='{ viewer { login } }' | column -t",
    "gh api graphql -f query='{ viewer { login } }' -t '{{.data}}'",
    "gh api graphql -f query='{ viewer { login } }' | cut -d$'\\t' -f2",
    "gh api graphql -f query='{ viewer { login } }' --jq .data | date -d \"$d\"",
    'gh pr view 70 && git merge --no-edit FETCH_HEAD',
    'curl https://api.github.com/repos/privlin-lgtm/cited-rag-agent/pulls/70',
  ])('lets %s through', (command) => {
    const result = run(command);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });
});
