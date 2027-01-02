import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { askToMerge, mergeRule } from './merge-check.mjs';

const { cwd, tool_input: input = {} } = JSON.parse(readFileSync(0, 'utf8'));
const typed = input.command ?? '';
const joined = typed.replace(/\\\n/g, '');
const raw = joined === typed ? typed : `${typed}\n${joined}`;
const quoted = [];
const command = raw.replace(/(["'])((?:\\.|(?!\1)[^\\])*)\1/g, (_, __, body) => `"${quoted.push(body) - 1}"`);
const unquote = (text) => text.replace(/"(\d+)"/g, (_, index) => quoted[index]);
const flat = raw.replace(/["'\\]/g, '');
const guarded = new Set(['main', 'master', 'sandbox', 'qa']);
const vercel = '(?<![\\w-])(?:vercel|vc)(?![\\w-])';
const flag = '(?:\\s+-\\S+(?:\\s+(?:-(?=\\s)|[^\\s-]\\S*))?)';
const mergePath = '\\/pulls\\/(?:\\$\\((?:[^()]|\\([^()]*\\))*\\)|\\$\\{[^}]*\\}|`[^`]*`|(?!\\$[({])[^\\s/<`])+\\/[\\w/]*merge\\b(?!-)';
const api = '(?:\\bgh\\s+api\\b|\\bapi\\.github\\.com\\b)';
const graphql = new RegExp(`${api}.*\\bgraphql\\b`, 'is');

let depth = 0;
const parts = command
  .replace(/`[^`]*`/g, (text) => text.replace(/&&|[;|]/g, ' '))
  .replace(/&&|[();|]/g, (mark) => {
    if (mark === '(') depth += 1;
    if (mark === ')') depth = Math.max(0, depth - 1);
    return depth && mark !== '(' && mark !== ')' ? ' ' : mark;
  })
  .split(/&&|[;|]/);

const onGuardedBranch = () => {
  const { status, stdout } = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, encoding: 'utf8' });
  return status !== 0 || guarded.has(stdout.trim());
};

const pushesToGuarded = (segment) => {
  const [, rest] = segment.match(new RegExp(`\\bgit${flag}*\\s+push\\b(.*)$`)) ?? [];
  if (rest === undefined) return false;
  const [, ...refspecs] = rest.split(/\s+/).map(unquote).filter((arg) => arg && !arg.startsWith('-'));
  const targets = refspecs.length
    ? refspecs.map((spec) => spec.replace(/^\+/, '').split(':').at(-1).replace(/^refs\/heads\//, ''))
    : ['HEAD'];
  return targets.some((target) => (target === 'HEAD' ? onGuardedBranch() : guarded.has(target)));
};

const blocked = [
  new RegExp(`\\bgh\\b${flag}{0,20}\\s+pr\\b${flag}{0,20}\\s+merge\\b`, 'i'),
  /\bgh\s+alias\s+(?:set|import)\b/i,
  new RegExp(`${vercel}.*\\s--prod\\b`, 'i'),
  new RegExp(`${vercel}.*\\s--target[=\\s]+production\\b`, 'i'),
  new RegExp(`${vercel}\\s+(?:promote|rollback|alias)\\b`, 'i'),
];

const readsEnvFile =
  /(?<![\w.-])\.env(?![\w-])(?!\.example\b)/.test(raw.replace(/--env-file-if-exists=\S+|\bcp\s+\.env\.example\s+\.env\.local\b/g, '')) ||
  (/--env-file-if-exists=/.test(raw) && /\s(?:-[a-zA-Z]*[ep][a-zA-Z]*|--eval|--print)(?:[=\s]|$)/.test(raw));

if (readsEnvFile) {
  console.error('Blocked: .env, .env.local and .env.*.local are never read. Scripts load them with --env-file-if-exists.');
  process.exit(2);
}

const mergeRequest = () => {
  if (/[;&|`$<>(){}\\\n]/.test(raw)) return null;
  const tokens = raw.trim().split(/\s+/).map((token) => token.replace(/^(["'])(.*)\1$/, '$2'));
  if (tokens[0] !== 'gh' || tokens[1] !== 'api') return null;
  const fields = new Map();
  let method, endpoint;
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i];
    const [flag, inline] = token.startsWith('--') && token.includes('=') ? [token.slice(0, token.indexOf('=')), token.slice(token.indexOf('=') + 1)] : [token, undefined];
    if (['-X', '--method'].includes(flag)) method = inline ?? tokens[++i];
    else if (['-f', '-F', '--field', '--raw-field'].includes(flag)) {
      const [key, ...value] = String(inline ?? tokens[++i]).split('=');
      if (fields.has(key)) return null;
      fields.set(key, value.join('='));
    } else if (!token.startsWith('-') && endpoint === undefined) endpoint = token;
    else return null;
  }
  const [, number] = String(endpoint).match(/^\/?repos\/privlin-lgtm\/cited-rag-agent\/pulls\/(\d+)\/merge$/) ?? [];
  if (method !== 'PUT' || !number || fields.size !== 2 || fields.get('merge_method') !== 'merge' || !/^[0-9a-f]{40}$/.test(fields.get('sha') ?? '')) return null;
  return { number: Number(number), sha: fields.get('sha') };
};

if (/\bgh\s+api\b.*(?:\/pulls\/\d+\/merge\b|\s(?:-[fF]|--(?:raw-)?field)[\s=]*merge_method=)/s.test(flat)) {
  const request = mergeRequest();
  if (!request) {
    console.error(
      `Blocked: merge with exactly gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/<number>/merge -f merge_method=merge -f sha=<full head sha>, as its own command. ${mergeRule}`,
    );
    process.exit(2);
  }
  try {
    console.log(askToMerge(request.number, request.sha));
  } catch (error) {
    console.error(`Blocked: no merge: ${error.message}`);
    process.exit(2);
  }
  process.exit(0);
}

if (
  /\bVERCEL_ENV\s*=\s*["']?production\b/i.test(raw) ||
  new RegExp(`${api}.*(?:${mergePath}|\\/merges\\b|\\brepos\\/\\S*%[0-9a-f]{2}|git\\/refs\\/heads\\/(?:main|master|sandbox|qa)\\b|\\bbranch=(?:main|master|sandbox|qa)\\b)`, 'is').test(flat) ||
  (graphql.test(flat) && /=@|\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch)\b/i.test(flat)) ||
  parts
    .map((part) => unquote(part).replace(/["'\\]/g, ''))
    .some((part) => graphql.test(part) && /\s(?:--input|-T|--upload-file)\b|\bquery=[$`]|\s(?:-d|--data[\w-]*|--json)[\s=]*[@$`]/.test(part)) ||
  (/\bgh\s+api\b.*\/contents\//s.test(raw) &&
    /\s(?:-X|--method)[=\s]*(?:PUT|DELETE|POST|PATCH)\b|\s-[fF]\s|\s--(?:raw-)?field[=\s]|\s--input[=\s]/i.test(raw) &&
    !/\bbranch=(?!(?:main|master|sandbox|qa)\b)[\w./-]+/.test(raw)) ||
  blocked.some((pattern) => pattern.test(command)) ||
  command.split(/&&|\|\||[;|\n]/).some(pushesToGuarded)
) {
  console.error(
    'Blocked: pushes to main, master, sandbox or qa, other merge routes and production deploys are Paul\'s to run. Push a named branch with git push -u origin <branch> and open a PR instead.',
  );
  process.exit(2);
}
