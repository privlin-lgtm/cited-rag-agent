# cited-rag-agent

An agent that answers questions about a pack of cross-border payments documents and shows how it got there. Claude searches the documents with tools and cites passages, and every citation is checked against the stored text before it is marked checked.

**Live:** https://cited-rag-agent.vercel.app · **Preview (Sandbox):** https://cited-rag-agent-git-sandbox-privlin.vercel.app

![The cancellation question answered with checked citations: the steps the agent took, the answer, and the cited excerpts with the cited sentences highlighted](docs/screenshot.png)

On a phone:

<img src="docs/screenshot-390.png" width="300" alt="The cancellation question answered on a 390 px phone screen, with the checked-citations header and the answer">

## Architecture

```mermaid
flowchart LR
  browser["Browser"] -- "POST /api/ask" --> route["Route handler: cross-site guard, rate limit, budget hold"]
  route --> loop["Agent loop: Claude Sonnet 5.6, up to 6 tool rounds"]
  loop -- "tool calls" --> tools["search_documents, keyword_search, read_neighbours, list_documents"]
  tools -- "query embedding" --> voyage["Voyage voyage-4"]
  tools --> db[("Postgres 18 + pgvector on Neon")]
  loop -- "final answer" --> check["Citation check, block by block"]
  check -- "stored chunks" --> db
  route -- "NDJSON: steps, answer, citations, done" --> browser
```

One Next.js app on Vercel serves the page and the API. The question route takes its limits before any model call, runs the loop, checks every citation against the chunks stored in Postgres and streams each step to the page as it happens. Ingest (`npm run ingest:corpus`, and each upload) extracts, chunks and embeds documents into the same database.

## How a citation is checked

1. The search tools return passages to Claude as `search_result` blocks, one per chunk, each holding the chunk's sentences as separate content blocks, with citations enabled. A citation names a result by index and a range of sentence blocks inside it.
2. The server keeps one list of every `search_result` it sent in the run. A citation's index points into that list, across all rounds.
3. For each cited sentence block the check confirms that the index is in range, that the result's chunk exists and belongs to a document in scope, and that the block text equals the block at the same position when the stored chunk is split again and appears in the stored chunk text. It compares block by block and never uses `cited_text` as one string.
4. The file and page shown come from the database row, never from the model's text. A citation that fails shows as "unchecked", and a sentence that a set of wording rules says needs a citation but has none shows as "no citation". The badge is green only when neither is found, the answer was not cut off and Claude searched the documents.

**What "checked" proves:** the cited sentences are in the stored text of a passage retrieved in that run. **What it does not prove:** that the sentence supports the claim it is attached to, or that the passage answers the question asked. The highlighted excerpt is there for a reader to judge that, and the retrieval evals below measure how often the passages that answer a question are found.

## The agent loop

Claude Sonnet 5.6 runs a tool loop of at most six rounds with four tools: `search_documents` (semantic), `keyword_search` (exact terms), `read_neighbours` and `list_documents`. Search results come back as `search_result` blocks, and the loop keeps one global block index across rounds. Each step streams to the page as newline-delimited JSON. When the model stops, the check runs. If embedding the query fails, the search falls back to keywords and the step says so.

Document text is data, not instructions. A hostile document can steer the prose of an answer but cannot forge a checked citation, because the check runs in code on the stored text.

## Decisions

- **A hand-written agent loop, not a framework.** The loop is about 200 lines in [lib/agent/loop.ts](lib/agent/loop.ts). It is the part worth reading, and a framework would hide the round cap, the final call that sends `tool_choice: none`, and the citation index that runs across rounds.
- **Native search-result citations, not markers parsed from the text.** Claude cites a `search_result` block by index and a range of its sentence blocks, so code can check each citation against the stored chunk. A prompted `[source: file p. N]` marker can be invented; an index into what was sent can be checked.
- **A cost budget, not a question cap.** Each question holds $0.25 of the day's budget before its first model call and settles to its real cost, from each response's `usage`, when it ends. With $0.70 of a $1.00 budget spent, exactly one of ten simultaneous questions starts (there is a test). The hold was $0.10 until a question in outside testing cost $0.2244. The larger hold makes a burst less likely to pass the budget, but it also lets fewer questions run at once (4 on a $1.00 budget, not 10), and new ones get excerpts instead of a written answer once less than $0.25 is left. Runs that start together can pass the budget by at most (budget ÷ $0.25) × (a run's cost − $0.25).
- **A run stops searching when its hold is spent.** The loop checks between model calls: once a run has spent $0.25, it runs no more tools, asks for the answer from what it already has, and marks that answer "cut off". The call that passes the hold and the one or two after it still cost money, so this is a brake, not a hard ceiling: see feature 10 of [the spec](intent/2026-10-07-mvp/spec.md).
- **Degrade, don't fail.** When the day's question budget is spent, or held by questions in progress, a question still gets the three closest passages from one semantic search, with no Claude call. They are labelled "excerpts, not a written answer". If Voyage fails or the day's 2M embedding tokens are spent, semantic search falls back to Postgres full text and the step says so. (With both budgets spent, a question is refused.) If the visitor leaves, the run is meant to stop before its next model call. On Vercel the function is never told that the visitor left, so the run finishes and is logged as complete. The rest of the run still happens: at most six more model calls, in practice the cost of a finished question (about $0.03 to $0.05, measured on Sonnet 5.5), and every call's cost is still counted.
- **Retrieval, not the whole corpus in context.** A November spike loaded all nine documents into a cached prompt instead. It answered as well as retrieval, but a cold question cost $1.08 against $0.04, so retrieval stays. See [docs/spikes/cag-baseline-2026-11-16.md](docs/spikes/cag-baseline-2026-11-16.md).
- **One database for vectors and rows.** pgvector keeps the embeddings beside the documents, chunks and limit windows: one fewer service, and every retrieval query is plain SQL.
- **Tests on PGlite, checked on Neon.** Unit tests run on PGlite through the same `Db` interface. postgres.js encodes a JSON string parameter twice and PGlite doesn't, so every JSON parameter goes through `$n::text::jsonb`, and `npm run smoke:sql` runs every statement on a real Neon database and rolls it back.
- **Production is built by Vercel, after approval.** Vercel's secret values are write-only, so a build in GitHub couldn't use them. The Release workflow waits for approval, migrates and ingests, then has Vercel build and deploy the commit and checks `/api/health`.

## Stack

Next.js 16 (App Router) and React 19 on Vercel; TypeScript; Tailwind 4. Postgres 18 with pgvector on Neon: HNSW for semantic search and a generated `tsvector` for keywords. Voyage `voyage-4` embeddings. The Anthropic Messages API through `@anthropic-ai/sdk`. Vitest, with PGlite standing in for Postgres.

## Limits and cost

- Per address: 15 questions an hour and 10 uploads a day.
- Uploads: one `.md`, `.pdf` or `.txt` file of at most 4 MB, 40 pages and 100,000 estimated tokens, deleted after 24 hours.
- Spend: a daily model budget, $1 by default and raised on demo days, with $0.25 held for each question while it runs, and 2M embedding tokens a day. Once the model budget is spent, questions get excerpts only, which still count against the 15 an hour and the embedding tokens; once those tokens are spent too, questions are refused until the reset.
- Measured on Claude Sonnet 5.5 over 12 runs of the four example questions: $0.0365 and 7.8 s per question on average.

## Environments and releases

Three environments, each with its own Neon database: Sandbox (the `sandbox` branch and every feature preview), QA (`qa`) and production (`master`). A change merges into `sandbox`, then travels by pull request to `qa` and on to `master`. Every Vercel build first checks its environment variables and fails with the name of any that is missing or points at the wrong environment; preview builds then migrate their database before `next build`. Production waits for approval in GitHub: the Release workflow migrates, ingests the corpus, has Vercel build and deploy the commit, and checks `/api/health`. Migrations are additive, so the code already running works with the new schema.

The workflow: [.github/workflows/pipeline.yml](.github/workflows/pipeline.yml)

## Rolling back a release

Vercel keeps earlier production deployments, so going back is quick. Pick by what broke.

**The release is bad: go back to the previous deployment.**

1. On the project's overview page in Vercel, choose Instant Rollback on the Production Deployment tile, pick the last good deployment and confirm. Nothing is rebuilt. That deployment runs with the environment variables it was built with, its `ANTHROPIC_MODEL` included.
2. Check that https://cited-rag-agent.vercel.app/api/health reports `"env":"production"`, then ask one of the example questions.
3. Take the change out of the code too, or the next release brings it back. Branch from `sandbox`, run `git revert -m 1 <commit>` with the commit that merged the faulty pull request into `sandbox` (not a promotion merge), and send the pull request through `sandbox`, `qa` and `master` as usual.
4. After a rollback, new pushes to the production branch no longer take over the live address. Vercel's documentation doesn't say whether that also holds for the `vercel deploy --prod` that the Release run uses (unconfirmed). So when the next Release run finishes, look at the Production Deployment tile: if it still shows the rolled-back deployment, choose Manage and promote the new one, which also turns automatic assignment back on. A green run doesn't prove the switch, because its health check calls the new deployment's own URL.

**Only the model is bad: go back to the previous model.**

1. In Vercel, set `ANTHROPIC_MODEL` for Production to the previous model, for example `claude-sonnet-5-5`. The code being deployed must list it in [lib/pricing.ts](lib/pricing.ts), or the build fails its environment check.
2. Redeploy the current production deployment from Vercel's Deployments page. A changed variable reaches only new deployments.
3. Check `/api/health` as above, then reload the live page, ask one example question and check that the "Last answer" line in the footer names the previous model. `/api/health` doesn't report the model.

**What a rollback leaves alone:**

- **The database.** Migrations are additive, so older code works with the newer schema. When a reverted change added a migration, keep its file: the Release run fails if the database's newest migration is not the newest file.
- **The corpus.** If the release changed the corpus or `INGEST_VERSION`, an Instant Rollback runs the older code on the newer passages. If the embedding model changed too, semantic search will be poor until the revert is released. The Release run of the revert ingests the changed documents again and removes a document the release added. If the release removed a document, the older code runs without it until the revert is released. A Release run that finishes while the live address still shows the older deployment also removes the documents its manifest dropped.
- **`ANTHROPIC_MODEL`.** An Instant Rollback doesn't change the setting. Before a revert to code that predates a model reaches an environment, set the variable there, for Preview as well as Production, to a model that code lists.

Vercel's documentation: [Instant Rollback](https://vercel.com/docs/instant-rollback) and [environment variables](https://vercel.com/docs/environment-variables).

## Running locally

Copy `.env.example` to `.env.local`, fill in the keys, then run these from the repo root.

```bash
npm ci
npm run migrate        # apply db/migrations to the database in .env.local
npm run ingest:corpus  # embed the nine documents (needs Voyage)
npm run dev            # http://localhost:3000
npm run lint && npm run typecheck && npm test && npm run build
npm run e2e            # two browser checks: citations open the right page, earlier answers stay (needs Docker, no paid call)
npm run smoke:sql      # every SQL statement through postgres.js, rolled back
```

`npm run corpus:fetch` re-downloads the documents from their sources and rewrites the manifest.

## Corpus

Nine documents, committed under `corpus/files/` with their sources, licences and hashes in [corpus/manifest.json](corpus/manifest.json): three US federal texts on remittance transfers (public domain), the PSD2 directive (EU reuse, source acknowledged), and five Mojaloop documentation pages (Apache-2.0, except the generic transaction patterns page, which states CC BY-ND 4.0). The PSD2 text is reused under EUR-Lex's legal notice, which applies the Commission's reuse policy (Decision 2011/833/EU), with the acknowledgement: "© European Union, https://eur-lex.europa.eu/, 1998–2026. Only the Official Journal of the European Union is authentic."

## The chain

[Intent](intent/2026-10-07-mvp/intent.md) · [Spec](intent/2026-10-07-mvp/spec.md) · [Plan](intent/2026-10-07-mvp/plan.md) · [Review of the first spec and plan drafts](intent/2026-10-07-mvp/review-2026-10-07.md)

The Python prototype this repo started as is kept at the tag `python-prototype`.

## Retrieval evals

`npm run eval` scores semantic search, keyword search and their reciprocal rank fusion (RRF, k=60) on 49 questions in [evals/questions.json](evals/questions.json). Each answerable question lists every file and page or heading whose text answers it, written after reading the ingested documents. A question is a hit at k when one of the top k passages is one of those. Six questions are answered only by a table in the CFPB guide, twelve name a CFR section or a PSD2 article, and several use plain words that the answering passage does not. Ten questions are not covered by the documents: five near misses and five off-topic questions. They pass when the top passage scores below a cutoff. The eval also reports doc recall@5, the share of a question's expected files found in its top 5 passages. Keyword search gets the question as OR-ed terms, the same query the app's keyword fallback sends. Semantic search runs with k=10 as the app does; RRF fuses the top 20 of each search by the sum of 1 ÷ (60 + rank). Each mode reports hit@1/3/5, MRR over its top 10 and doc recall@5, and the questions that name a section or article number get their own table. The not-found rule and the threshold use semantic search. The app still answers with semantic search; RRF is measured here only.

[evals/ground-truth.json](evals/ground-truth.json) is a separate sample for hand-checking: corpus quotes copied by a script at their pages, and words the corpus lacks for each question it does not cover.

First honest run, on the Sandbox corpus, 13 Oct 2026, on the first 14 questions:

| hit@1 | hit@3 | hit@5 | MRR (top 10) |
|---|---|---|---|
| 9/14 | 11/14 | 13/14 | 0.750 |

First run of the 43-question set, in the evals workflow on a fresh database, 29 Nov 2026 (33 answerable, 10 not covered):

| hit@1 | hit@3 | hit@5 | MRR (top 10) | doc recall@5 | not found |
|---|---|---|---|---|---|
| 28/33 | 30/33 | 32/33 | 0.894 | 0.914 | 6/10 at a top score below 0.460 |

Latest run, in the same workflow, 2 Jan 2027, on all 49 questions (39 answerable, 10 not covered):

| hit@1 | hit@3 | hit@5 | MRR (top 10) | doc recall@5 | not found |
|---|---|---|---|---|---|
| 32/39 | 35/39 | 38/39 | 0.878 | 0.915 | 6/10 at a top score below 0.460 |

All five off-topic questions pass the not-found rule. Four of the five near misses fail it, because their wording sits close to real passages; a score cutoff alone does not catch them.

The check fails when semantic hit@5 falls below 31 of 33, compared as a share (so at least 37 of today's 39), or the not-found passes below 5 of 10 ([evals/threshold.json](evals/threshold.json), set one question under the 29 Nov run). Before 29 Nov it failed below 12 of 14, one question under the first 14-question run. [The evals workflow](.github/workflows/evals.yml) ingests the corpus into a fresh pgvector service, so it tests ingest as well as search, and runs on pull requests that touch ingest, search, the agent, the corpus or the eval set. One run spends about 179,000 Voyage tokens (178,185 to ingest the corpus and 967 for the questions), which is free inside Voyage's 200M free tokens, and makes no Anthropic calls.

`npm run eval:answers -- --max-usd 8` scores the answers instead of the search. It asks each question three times through the app's agent loop and three times in one pass (one hybrid search, then one answer call), and reports how many questions pass all three times, with the cost of each mode. It makes paid Anthropic calls, so it runs by hand and not in CI. It has not had its first full run yet.

## Demo

A five-minute walk-through, with the questions to ask and what to point at: [docs/demo.md](docs/demo.md).

## Status

Sandbox, QA and production are live, with retrieval evals in CI and a release pipeline gated on approval. Production went live on 21 October 2026, promoted through QA by PR #28 and PR #29. Every change reaches production through `sandbox` and `qa`.

## Local secrets

<!-- yanshuf-secrets -->

`.env.local` holds Sandbox credentials only and is kept in Paul's encrypted secrets archive. The key names are in `.env.example`.
