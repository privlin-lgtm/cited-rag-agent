# Plan: cited-rag-agent  (from spec.md, 2026-10-07) · Status: approved
Revised 2026-10-07 after the build session's review (`review-2026-10-07.md`).
Revised 2026-11-22 after the promotion reviews (#74, #75): CLAUDE.md's rules since the 17 Nov trim (#63), and spec references by section instead of line number.

Times are Israel time. The build runs in Claude Code on Paul's machine, from the repo root `C:\Users\privlin\Projects\personal-knowledge-RAG-system`. The planning session writes the prompts and Paul runs them. Each milestone is one PR; the agent pushes named branches and opens PRs, and Paul's merge is the release.

## Milestones
| # | What | Branch → target | When | Paul |
|---|---|---|---|---|
| M0 | Intent, spec, plan, plus the build session's review of the spec and plan (`review-2026-10-07.md`) and these revisions; gate commits on `flow/mvp` | `flow/mvp` → `master` (PR #9) | Wed 7 Oct 12:00–14:00 | **Accept the intent; approve the spec (with decisions D1–D6) and the plan; merge** |
| M1 | Scaffold and guardrails (workflow Phase 3a): the `sandbox` branch; the Python code leaves the tree; Next.js app; one command each for lint, typecheck, test and build; the `Db` interface with both drivers; `0001_init.sql` and `scripts/migrate.ts`; `/api/health`; the agent files in the appendix; CI; Dependabot | `m1-scaffold` → `sandbox` | Wed 14:00–16:30 | **Manual approvals until the hooks are proven; review and merge by 17:30, then close Dependabot PRs #1–#8 (or let the M2 session do it)** |
| S1 | Accounts and keys: Neon Sandbox project; Anthropic workspace (limit $20) and key; Voyage key (no card); Vercel project (region `fra1`, protection off, env vars); `.env.local` copied into the secrets archive | n/a | Wed 16:30–17:45, or 20:00 before M2 | **About 30 min, steps from the planning session** |
| M2 | The corpus pack committed with manifest and hashes; extractors, chunker, sentence splitter, Voyage client, versioned ingest; semantic and keyword search; the real corpus ingested into Sandbox | `m2-ingest` → `sandbox` | Wed 7 Oct, about 16:30–18:00 (it ran in the afternoon; there was no class) | **Start the session, approve its plan, merge** |
| M3 | Agent loop (Fable designs it in plan mode, Sonnet builds it), NDJSON stream, citation check, three-column UI, example questions, limits and budgets, upload, cleanup cron, environment badge; deployed to the Sandbox preview | `m3-agent` → `sandbox` | Thu 8 Oct 08:30–12:30 | **Start the session, review, merge** |
| ★ | **FIRST CUT:** M1–M3 on the Sandbox preview URL with the real corpus | | **Thu 8 Oct ~13:00** | **Walk-through 13:00–16:00 with same-day fixes; apply Thu evening** |
| Fix | First-cut hardening and portfolio quick wins, from the walk-through and the validate review: a $0.10 budget reservation per question, a 100,000-token upload cap with per-batch embedding debits, a cross-site write guard, one server log line per run, interface fixes (status line, rendered Markdown in excerpts, labelled scores, header and footer links, favicon, Open Graph tags), the README, and an hourly Sandbox cleanup workflow | `fix/first-cut` → `sandbox` | Thu 8 Oct | **Review and merge; switch the default branch to `sandbox`; run `cleanup.yml` once by hand** |
| Polish | Second validate pass fixes: a neutral "no citations" badge, AnswerPanel tests (T5), <sup> in Markdown excerpts, the README spend line, and a concurrency group in cleanup.yml that re-registers its schedule | `fix/sandbox-polish` → `sandbox` | Fri 9 Oct | **Review and merge; confirm a scheduled cleanup run** |
| M4 | Eval set (12–15 questions), `npm run eval` (hit@1/3/5, MRR), CI job with a pgvector service, job-summary table, threshold set from the first run | `m4-evals` → `sandbox` | Tue 13 Oct | **About 1.5 h of sessions plus review** |
| M5 | Neon QA and production projects; GitHub Environments with production gated on Paul's approval; Vercel env scoping and `git.deploymentEnabled.master: false`; `pipeline.yml` (migrate, then ingest; on `master` it waits for Paul's approval, migrates, ingests, then runs `vercel deploy --prod`, which Vercel builds), plus QA in `cleanup.yml`, the GitHub Actions trigger for `/api/cron/cleanup` that the fix PR adds for Sandbox, because Vercel runs cron jobs on production only; first promotion sandbox → qa → master; before the first promotion, a build-time env check (validate E4) and security headers (validate S3: `X-Content-Type-Options: nosniff`, `frame-ancestors` or `X-Frame-Options`, `Referrer-Policy`; a CSP only with a test); the Sandbox stable URL keeps working throughout, because Paul's job applications link to it | `m5-environments` → `sandbox`, then promotion PRs | Wed 14 – Thu 15 Oct | **About 40 min of setup, plus the approvals in each promotion** |
| M6 | README (architecture, running locally, "Local secrets" with `<!-- yanshuf-secrets -->`), demo script, responsive and Lighthouse pass, Claude PR review (brought forward to PR #15; see Model split); from the validate review: stop the agent when the visitor disconnects (E2), an explicit error for a `tool_use` stop with no tool block (E7), render or strip the model's headings and tables in the answer (E10), type `sessionId({ create: true })` as a string (E11), and an Excerpts message when an answer cites nothing; after the first promotion, the README's live link and the repository's About website point at production, with the Sandbox URL kept as the preview | `m6-readme` → `sandbox` → promotion | Wed 21 Oct | **Final walk-through Wed 21 Oct** |
| Snippet | Plan branch 4 (link review 29 Nov, item 9): excerpts shrink to the cited sentences with `…` for gaps and a "Show whole passage" toggle, and a cited sentence that opens on a word pointing back ("this", "it", "however") gets the sentence before it from the same chunk, greyed and not highlighted; display only (Paul's card, 5 Dec) | `fix/snippet-lead-sentence` → `sandbox` | Tue 8 Dec | **None: standing sandbox OK** |
| Citation regression | Plan branch 10 (link review 29 Nov, items 4 to 6): saved runs in `lib/fixtures/citation-regression.json`, hand-built from the committed corpus (recording needs Sandbox keys), replayed through `checkCitations` on PGlite in `npm test` with no API calls; test only, no app change | `claude/project-thread-jr55qp` (planned `fix/citation-regression-set`) → `sandbox` | Tue 8 Dec | **None: standing sandbox OK** |
| Ingest diff | Plan branch 11 (link review 29 Nov evening, item 10): `npm run ingest:diff` ingests the corpus on PGlite with another commit's ingest code and with the working tree's, compares every stage per document and lists text that went missing, before branch 8 re-chunks anything; read-only, no SQL change, no paid call, no app change | `claude/project-thread-bl7616` (planned `fix/ingest-diff`) → `sandbox` | Thu 24 Dec | **None: standing sandbox OK** |
| No-search flag | Link review 3 Dec, item 1: an answer given without a search says "answered without searching" in the badge, never in green or grey; no extra model call, no change to `lib/agent/`; `eval:answers` uses the same rule | `claude/project-thread-a3maw8` (planned `fix/flag-no-search-answers`) → `sandbox` | Thu 24 Dec | **None: standing sandbox OK** |
| Earlier answers | Outside tester's feedback, 3 Dec: earlier questions and answers stay on the page above the question box, for display only; nothing from them is sent to Claude, and no change to `lib/agent/` or the API | `claude/project-thread-d7baln` → `sandbox` | Thu 24 Dec | **Merge when green: Paul's pick in the project thread, Fri 25 Dec** |

The full set was due Wed 14 Oct, with Thu 15 as buffer. M4 started a day late, on Tue 13. M5 was built on Wed 14 and merged on Thu 15. The first promotion reached production on Wed 21 Oct, and M6 ran on Wed 21 Oct. Sunday 11 is TriviaFoundry's launch, so nothing is planned here that day.

**Wednesday 7 October had no class,** so S1 was done by 15:45 and M2 started straight after; M3 can follow the same evening. The first cut is due on Thursday 8 October in the morning, leaving the afternoon for Paul's walk-through and the application.

Until the first promotion in M5, `master` holds only the chain. The first cut lives on `sandbox`, the integration branch. Vercel builds `master` as production when the project is imported in S1; that build fails harmlessly, because `master` has no app yet. The Dependabot PRs for the Python code (#1–#8) close when M1 merges, the same day the code leaves (a.3).

## Files that change
- **Removed** (kept at tag `python-prototype`): `rag/`, `tests/`, `data/`, `docs/decisions/`, `pyproject.toml`, `pytest.ini`, `requirements.txt`, `requirements-dev.txt`, `.github/workflows/ci.yml` and `.github/dependabot.yml` (both replaced), `.env.example` (replaced). The untracked `.venv/`, `.mypy_cache/` and `.ruff_cache/` folders are deleted from disk.
- **App:**
  - `app/layout.tsx`, `app/page.tsx`, `app/icon.svg`, `components/*`
  - `app/api/{ask,upload,documents,documents/[id],health,cron/cleanup}/route.ts`
- **Library:**
  - `lib/{env,db,embed,search,limits,pricing}.ts`
  - `lib/{corpus,manifest,documents,session,upload,api,deps,run-state,inline-markdown,utils,evals}.ts`, the test helpers `lib/{fake-embedder,test-pdf}.ts` and `lib/agent/test-setup.ts`, and the upload fixture `lib/fixtures/acme-pay-terms.pdf`
  - `lib/ingest/{extract,chunk,index}.ts`
  - `lib/agent/{loop,tools,prompt,sentences,citations}.ts`
- **Data:**
  - `db/migrations/0001_init.sql`
  - `corpus/manifest.json`, `corpus/files/*` (committed), plus the Mojaloop `LICENSE.md` (the repository ships no NOTICE)
  - `evals/{questions,threshold}.json`
- **Scripts:** `scripts/{migrate,corpus-fetch,ingest-corpus,retrieval-check,smoke-sql,eval,vercel-build}.ts`
- **Pipelines:** `.github/workflows/{ci,cleanup,evals,pipeline}.yml`, `.github/dependabot.yml`
- **Agent setup:** `AGENTS.md`, `CLAUDE.md`, `REVIEW.md`, `.claude/settings.json`, `.claude/hooks/{no-placeholders,production-gate}.mjs`, `.claude/agents/{verifier,architect}.md`
- **Config and docs:** `package.json`, `package-lock.json`, `tsconfig.json`, `next.config.ts`, `eslint.config.mjs`, `vitest.config.ts`, `postcss.config.mjs`, `app/globals.css`, `vercel.json`, `.env.example`, `.gitattributes`, `.gitignore`, `.worktreeinclude`, `README.md`, `docs/screenshot.png`, `docs/screenshot-390.png`, `docs/demo.md`. Scripts run through `tsx` with `--env-file-if-exists=.env.local`.

## Schema delta
From nothing to the spec's four tables:
- `schema_migrations`, created by `scripts/migrate.ts`;
- `documents`, `chunks` and `usage_windows`, created in `0001_init.sql`, along with the `vector` extension and the HNSW and GIN indexes.

## Model split
- **(As built in October)** **Claude Code, Sonnet 5.5, the build default:** implements M1–M6 from this plan. Its coding scores match Fable's on published benchmarks; it's faster, and it follows a tight spec literally.
- **(As built in October)** **Claude Code, Fable 5.1, the judgement steps:**
  - plan-mode reviews of the spec and of each milestone's approach;
  - the design of M3's agent loop and citation check (plan mode first, then Sonnet implements);
  - the verifier pass before each PR;
  - any problem where the same test fails two cycles running.

  A session can't change its own model, so this runs two ways:
  - The main session stays on `sonnet`, and each prompt's first line says when Paul should switch with `/model fable` for a review step.
  - The `verifier` and `architect` subagents carried `model: fable` in their frontmatter, so they ran on Fable whenever the Sonnet session called them. Since 10 Nov 2026 they carry `model: inherit` and run on the session's model. `AGENTS.md` tells the session to call `verifier` before every PR, and `architect` after the same test fails twice.

  Fable has its own weekly allowance on Paul's Max plan (separate from the main limit; usage credits off), so splitting the work spreads it across two limits. The coding model is Opus 5.6 (since 21 Dec 2026). CLAUDE.md's rules apply to every model.
- **First-pass PR review:** brought forward from M6 by Paul's decision on 9 Oct. PR #15 (`fix/pr-reviewer`) adds a reviewer on Opus 5.5 that applies REVIEW.md to every non-draft pull request from this repository. The verifier (session model) still runs before each PR. Whether the reviewer gets its secret, and its spend, is Paul's decision, made with his other agent settings.
- **From 10 Nov 2026 (Paul's rule; Opus 5.6 since 21 Dec 2026, Opus 5.5 before that):** Opus 5.6 for coding and everything else, and as the Claude Code default model, because subagents inherit it. Fable 5.2 only for planning, big architecture or hard-bug calls, and only when Paul asks. A one-evening Fable coding trial on 9 Nov used 46% of the Fable meter. The app's runtime model does not change without a test in this repo.
- **App runtime:** Claude Sonnet 5.6 (5.5 until Dec 2026) for the agent ($2 / $10 per M tokens), chosen after [a comparison on the 46 eval questions](../../docs/spikes/sonnet-5-6-comparison-2026-12-22.md); Voyage `voyage-4` for embeddings.

## Proof
- **M1:**
  - `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass locally and in CI.
  - Tests show `0001_init.sql` applied through `scripts/migrate.ts` on PGlite via `Db`, a cosine query on a 1024-dim vector returning the nearest row, and env validation rejecting an `ANTHROPIC_MODEL` missing from `lib/pricing.ts`.
  - Each hook has been triggered once on purpose and blocked: a `TODO` comment in code, and `git push --dry-run origin HEAD:sandbox` (a dry run, so nothing moves even if the hook failed).
- **M2:**
  - Tests show:
    - every committed corpus file matches its manifest hash;
    - no chunk exceeds 600 estimated tokens;
    - every PDF chunk carries `p. N`;
    - the sentence splitter keeps "12 C.F.R. 1005.31" and "§ 1005.33(a)" in one block, and its blocks rejoin to the chunk text;
    - a second ingest at the same version changes nothing, while a version bump replaces the rows;
    - semantic and keyword search find the expected fixture chunk.
  - The real corpus is in Sandbox, with each document's pages, chunks and Voyage tokens printed and no truncation errors.
- **M3:**
  - Citation-check tests pass on valid citations across two rounds (a global index), and fail on an out-of-range index, an altered sentence, and a chunk from outside the run. Every failure shows as unchecked.
  - Loop tests cover `refusal`, `max_tokens` and the forced final call with `tool_choice: none`.
  - Limit tests: the 16th question in an hour gets a 429 with its reset time, and a question after the daily budget is spent makes no model call (it was refused until 2026-12-24; since then it gets excerpts, spec feature 10).
  - On the Sandbox preview, each of the four example questions gives at least one checked citation and none unchecked, and the steps stream live.
  - A small PDF upload is answerable, and the cleanup job removes it.
- **First cut:** Paul's walk-through on the preview with the real corpus. Measured cost and latency per question replace the spec's estimates.
- **Fix PR:**
  - Tests show the budget reservation (one of ten simultaneous questions starts with $0.85 spent, or $0.70 since the hold became $0.25 on 2026-12-24, and the window holds exactly the actual cost after every kind of run), the upload cap and the per-batch debit, the cross-site guard on each write route, and one log line per run.
  - On the preview, `/api/health` reports Sandbox, a foreign `Origin` and `Sec-Fetch-Site: cross-site` get 403, a 500 KB text upload gets a 413, and the Mojaloop example shows rendered Markdown, labelled scores, the status line and a checked citation with no console error or 404.
- **Polish PR:**
  - Tests show the answer header and markers for checked, unchecked and absent citations, a declined answer with no badge, and no `<sup>` text left on any Mojaloop line.
  - On the preview, an answer that follows a search and cites nothing shows "no citations" in a neutral badge with no red box.
  - After the merge, runs labelled Scheduled appear on the cleanup workflow page.
- **M4:**
  - The job summary shows hit@1, hit@3, hit@5 and MRR.
  - A branch that breaks retrieval on purpose fails the job.
- **M5:**
  - One change travels sandbox → qa → master.
  - Sandbox and QA builds migrate before building.
  - The production pipeline waits for Paul's approval, migrates, ingests, has Vercel build and deploy the commit, and its health step reports `production` and the newest migration.
  - `/api/health` reports a different database in each environment.
  - Tests cover the build-time env check (a missing or blank variable, an unset model or budget, the wrong `APP_ENV` for production, `qa` and other previews, a pooled migration URL, URLs from two databases) and two migrate runs at once; the `m5-environments` preview build log shows the check passing and `nothing to apply` before `next build`.
  - Every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: strict-origin-when-cross-origin`.
  - On the production URL itself, before production is called live: `/api/health` shows production's database, one example question gives checked citations and none unchecked, an upload can be asked about and then deleted, and one Vercel cron cleanup run appears in the production logs.
- **M6:**
  - The README renders on GitHub.
  - Tests show a visitor who leaves after the first tool round causing no second model call, with the first call's cost in the window and `abandoned` in the log line (in tests; on Vercel the run is never told, see spec.md feature 10, Server log); a `tool_use` stop with no tool block ending in the explicit error; a heading, a table with a citation in a cell, and indented list items rendered as the spec says; the Excerpts column's messages; and the page's sections in the stacked order.
  - The test suite passes while `npm run build` runs alongside it (`hookTimeout` 30 s).
  - On the `m6-readme` preview at 390 px, the sections stack in that order and nothing scrolls sideways except a wide table.
  - The PSD2 licence names EUR-Lex's legal notice, and the README quotes its acknowledgement.
  - In the final walk-through, a question left after its first step shows `"status":"abandoned"` in the production logs (replaced 2 Nov 2026: not reported on Vercel; see spec.md feature 10, Server log).
  - Lighthouse scores at least 90 for performance and accessibility on production.
  - The 5-minute demo has been rehearsed once end to end.
- **No-search flag PR:**
  - Tests show that an answer with no search behind it is never green or neutral, and that a document list, a refused search or neighbours alone don't count as a search.
  - With a stubbed model at 1280 px and 390 px, an answer given without a search shows the amber badge and the line under it, and a searched one shows neither.
- **Snippet PR:**
  - `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass locally and in CI.
  - Tests show a cited sentence opening with "This", "It", "However", "these", "For example", bold Markdown, a link, or a `-`, `+`, `1.` or `a)` list marker getting the sentence before it greyed and outside the highlight; no lead-in for a sentence that opens on its own, for "Items", "Thistle", "IT", "THIS", "So-called" or "And/or", at the start of the chunk, or when the sentence before is cited; one `…` for each left-out run; the greyed lead-in and the toggle when the lead-in is the only uncited sentence; the shortened text carrying the class that hides it while the whole passage is open (the hiding itself checked in Playwright at 1280 and 390 px); and the whole chunk with no toggle when every block or none is cited.
  - `lib/agent/citations.ts` and its tests are unchanged.
- **Citation regression PR:**
  - `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass locally and in CI.
  - `lib/agent/citation-regression.test.ts` ingests the fixture's corpus documents into PGlite with the fake embedder and makes no API calls.
  - Runs with no plant pass every citation, their excerpts show only stored chunk text, and each stored cited sentence still appears, in order, in the recorded `cited_text` (so a change in sentence splitting fails).
  - Planted runs fail with the recorded reason: a block range past the end or reversed or empty (`blocks`), a result the run never sent (`index`), a document outside the scope (`scope`), and a changed number in the block Claude saw (`text`).
  - A changed `INGEST_VERSION` fails a named test until the fixture is recorded again.
- **Prompt grounding PR:**
  - `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass locally and in CI.
  - Tests show every expected passage in `evals/prompt-checks.json` exists in the corpus, and the comparison output naming the source, or the failure, of each citation beside its text.
  - One paid `npm run compare:models -- --prompt-checks` run, read by hand on both models: neither outside-advice answer supplies outside advice, the cryptographic-binding answer opens with Article 97(2) and doesn't contradict itself, and the three controls stay correct.
- **Removed documents PR:**
  - Tests show a corpus document that left the manifest reported and kept without `--prune`, and with it deleted with its passages and gone from keyword search, an upload with the same filename kept, and only the new text left after a document changes in place.
  - Tests show a pruning run stopping with nothing changed when the document's file is still committed, when it would remove more documents than the manifest keeps, and on an empty manifest, and removing nothing when an ingest fails.
  - A test shows the evals stopping on a corpus document that is not in the manifest.
  - `npm run smoke:sql` passes against a throwaway Postgres with pgvector. It runs on no live database before the merge.
- **Agent result notes PR:**
  - `npm run lint`, `npm run typecheck`, `npm test` and `npm run build` pass locally and in CI.
  - Tests show the model told of a keyword fallback in the result titles and in an empty result, no text added after the tool results, and unchanged titles when the query was embedded.
  - Tests show an `end_turn` with no answer text ending in an error that keeps the retrieved passages, also after the spending stop.
- **Version questions PR:**
  - A test shows every expected page or line range of the three version questions carrying the date of the change, and both limits for the two safe-harbor questions.
  - The hand-check fixture holds a corpus quote for each, unchecked.
  - The evals workflow passes with `evals/threshold.json` unchanged.
- **Citation e2e PR:**
  - `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run e2e` pass locally and in CI.
  - `e2e/citation.spec.ts` asks one question of the built app with a stubbed model, on a throwaway Postgres, and makes no paid call.
  - It opens each citation's excerpt and its "Open source" link, and finds the cited sentence on the page the link names, in the committed PDF of the document the link names.
  - It fails when the link names no page or another page.
- **Earlier answers PR:**
  - `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and `npm run e2e` pass locally and in CI.
  - Component tests show each earlier question with its own answer, badge, steps and excerpts, unique ids, no live region, and an excerpts-only answer that keeps its notice and passages.
  - `e2e/citation.spec.ts` asks two questions: the second request carries only the second question, the first answer stays with working markers, and no id is used twice.
  - At 1280 and 390 px, from the second answer on, the question box is at the top of the window after each new question, also after a refused one, and nothing scrolls sideways.

## Risks
1. **M3 slips past Thursday morning:** the walk-through and the application move to Thursday afternoon; the planning session flags it as soon as it's clear.
2. **Voyage rate limits:** the account now has a payment method, so `voyage-4` runs at the standard limits (2,000 requests and 8M tokens a minute) and the 200M free tokens still apply. Without a card the limits were 3 requests and 10K tokens a minute (Voyage's 429 reply says so), which stretched M2's first ingest to about 25 minutes; with the card, a full ingest of the 0.18M-token corpus takes about a minute. Ingest keeps exponential backoff on 429s. A question's query embedding makes one attempt with a 5 s deadline and falls back to keyword search (spec feature 6). The app's 2M-token daily embedding budget and the $5 project alert are the only spend controls, because Voyage has no hard cap.
3. **A corpus source refuses scripted downloads:** Paul downloads it once in a browser into `corpus/files/`, and the hash goes into the manifest.
4. **Multi-call agent latency on Vercel:** `maxDuration` of 120 s (Pro allows up to 800), streaming so progress is visible, and the round cap.
5. **PDF extraction on the CFPB guide's tables:** inspect the extracted text in M2 and adjust the packing and the splitter's table-row rule.
6. **Claude answers without citing:** the system prompt requires citations, the answer header shows the checked count, and the first-cut walk-through tests it.
7. **Next.js 16.4.0 is one day old:** pinned exactly, with 16.3.x as the fallback. TypeScript stays on `~5.9.3` (patch updates only), because npm's `latest` is the 7.x Go compiler; Dependabot ignores TypeScript majors.
8. **Neon cold start after 5 idle minutes:** about a second on the first query. Acceptable for a demo.
9. **Windows specifics:** hooks run as Node scripts under Git Bash with `CLAUDE_CODE_USE_POWERSHELL_TOOL=0`, and `.gitattributes` pins LF.
10. **Scheduled workflows stop after 60 idle days:** GitHub disables a repository's schedules after 60 days without activity, so cleanup.yml would stop silently. Any push keeps them alive; M5's pipeline will.
11. **A variable missing or mistyped on QA or production:** the build-time env check fails that build with the variable's name. Fix it in Vercel, then redeploy (for production, re-run the Release job).

## Rejected alternatives
- **Finishing the Python prototype:** the posting asks for Node.js and React, and the prototype's design flaws go deeper than a fix.
- **Vercel AI SDK, LangChain or LlamaIndex:** they hide the loop an interviewer wants to read, and the hand-written loop is small.
- **Prompted `[source: file p. N]` markers parsed out of the text:** native search-result citations give sentence-level spans that code can check mechanically.
- **A separate vector database:** pgvector keeps vectors beside the relational data, with one fewer service and bill.
- **A local embedding model:** the brief prefers an API provider, and serverless cold starts make a local model slow.
- **A re-ranker:** not now; hit@k will show whether one is needed.
- **Building in a cloud session:** the build runs in Claude Code on Paul's machine, as his workflow sets out.
- **Fable 5.1 or Opus 5.5 for the whole build:** slower and heavier on limits, for no measured coding gain over Sonnet 5.5 on a tight spec. Fable is kept for the judgement steps.
- **`@electric-sql/pglite-socket` in tests (a.1):** it would hide the storage interface the intent carries over. The `Db` interface with two drivers is smaller and shows the idea.
- **Corpus files in a GitHub Release asset, Vercel Blob or an Actions artifact (a.4):** an extra moving part for about 5 MB. Committing them keeps every checkout, CI run and eval reproducible.
- **Supabase for the three environments (c, D1):** the direct host is IPv6-only, free projects pause after a week idle, and QA plus production on Pro costs about $35 a month. Neon Free does the job at $0. The session-pooler rule stays in the spec in case D1 changes.
- **Lowering the global question cap instead of a cost budget (c):** a question cap doesn't track what is actually spent. A daily cost budget, fed from each response's `usage`, does.
- **A Vercel protection bypass token for previews (c):** interviewers would need a special link. Protection off is simpler for a public demo whose limits already protect the keys.
- **Accepting broken feature previews until merge (b.11):** a feature preview that fails against the old schema can't be reviewed. Additive migrations applied at preview build time keep every preview working.
- **Vercel auto-deploying production on merge (b.12):** new code could reach the old schema while the migration waits for approval. The pipeline migrates first, then deploys.
- **Building production in GitHub (`vercel build`, then `vercel deploy --prebuilt --prod`):** Vercel Secret values are write-only, so `vercel pull` writes "[SENSITIVE]" in their place, and a build in GitHub could neither check nor use production's secrets without copying them into GitHub too. After approval and migration, the pipeline has Vercel build the commit instead (Paul, 13 Oct).
- **Forced `tool_choice` (`any` or `tool`) for the final round (b.5):** it returns a 400 on Sonnet 5.5 and 5.6. `none` forces the answer instead.
- **Adaptive thinking with `display: "updates"` (b.5):** it needs a beta header. `between_tools` is generally available on Sonnet 5.5 and gives the same progress updates without up-front thinking. Reversed in December 2026: Sonnet 5.6 rejects `between_tools`, so the app now sends adaptive thinking with that header.
- **Storing sentence blocks (b.2):** the splitter is deterministic, so recomputing the blocks from the stored chunk keeps the schema minimal and the check honest.
- **`chunks.tokens` (d):** nothing reads it once Voyage's `usage` feeds the ingest report.

## Appendix: M1 guardrail files (b.13)
**`AGENTS.md`** (under one page):
- **Commands** from the repo root, each with a line of healthy output:
  - `npm run dev`
  - `npm run lint` (ESLint CLI)
  - `npm run typecheck` (`tsc --noEmit`)
  - `npm test` (Vitest)
  - `npm run build`
  - `npm run migrate` (Sandbox via `.env.local`)
  - `npm run corpus:fetch`
  - `npm run ingest:corpus`
  - `npm run eval`
- **Before reporting done:** run lint, typecheck, test and build, and paste the output. Fix the code, not the test.
- **Branches:** work on `m<N>-<slug>` or `fix/<slug>`, branched from `sandbox`. Push only with `git push -u origin <that branch>`, and open PRs into `sandbox`. Never push to `sandbox`, `qa` or `master`; never deploy. Since 2026-11-22 an agent may merge a PR into `sandbox` with a merge commit once Paul confirms that PR by number in words; since 2026-12-01 the same holds for PRs into `qa` and `master`, through `gh api` or the GitHub MCP merge tool. Since 2026-12-02 a PR into `sandbox` needs no per-PR confirmation once the Claude review and the verifier have run, their fixes are pushed and every check is green, unless it changes `evals/threshold.json`.
- **Migrations:** each change gets a new file, additive and safe for the code already deployed. Never edit an applied migration.
- **SQL:** goes through `Db` only, with `$n` parameters.
- **Secrets:** never read `.env`, `.env.local` or `.env.*.local`. `.env.local` holds Sandbox credentials only; QA and production credentials never come to this machine.
- **Citations:**
  - Never display a file or page taken from model text.
  - Check citations block by block, never `cited_text` as one string.
  - Never send forced `tool_choice` to Sonnet 5.6 or 5.5, and keep each model's settings in `requestSettings`.
- **Subagents:** call `verifier` before opening any PR and paste its report in the PR. Call `architect` when the same test fails two cycles running.
- When reviewing a pull request, apply `REVIEW.md`.
- **Known agent mistakes:**
  - installing TypeScript 7 (pin `~5.9.3`);
  - using `next lint`;
  - bumping `@electric-sql/pglite` without `@electric-sql/pglite-pgvector`;
  - connecting migrations through a pooled transaction endpoint;
  - retrying or working around a destructive command blocked by Paul's user-level GateGuard hook (`git rm -r`, `rm -rf`, `Remove-Item -Recurse`): give Paul the exact command, folder and window, and wait.

`AGENTS.md` also keeps the `nextjs-agent-rules` block that `next dev` writes and re-adds: a pointer to the version-matched Next.js docs in `node_modules/next/dist/docs/`.

**`CLAUDE.md`:** `@AGENTS.md`, followed by Paul's code-and-reply rules. Until 17 Nov 2026 this was the constraint block below, verbatim. The 17 Nov trim (#63) restated it in plain sentences and dropped the Target Model line and the .NET, ES module and JSX lines; CLAUDE.md is now the source.

**`REVIEW.md`:**
```markdown
# Review instructions

Tag every finding with its pass and a severity: Important or Nit.

## Passes
- Bugs: logic errors, edge cases, regressions; citation index mapping across rounds; limit and budget arithmetic; ingest versioning.
- Security: secrets reachable from client code, input validation at every route, IP hashing with the secret, the document-text-is-data guard intact, limits checked before any model call.
- Chain compliance: the diff matches spec.md and plan.md; flag anything built that neither mentions.
- Fixed rules: no placeholders or stubbed handlers, no speculative tables or columns, migrations additive, no forced tool_choice, an unchecked citation never shown as checked.

## Severity
Important = breaks behaviour, leaks data or secrets, or breaks a fixed rule.
Everything else is a Nit.

## Limits
At most five nits; summarise the rest as a count.
Skip generated files and anything lint or CI already enforces.
```

**`.claude/settings.json`:**
- `env`: `CLAUDE_CODE_USE_POWERSHELL_TOOL=0`.
- `permissions.defaultMode`: `default`.
- **Deny:**
  - `Read(./.env)`, `Read(./.env.local)`, `Read(./.env.*.local)`;
  - `Bash(gh pr merge *)`;
  - `Bash(git push * master)`, `Bash(git push * main)`, `Bash(git push * sandbox)`, `Bash(git push * qa)`.
- **Allow:**
  - `git status`, `git diff *`, `git log *`, `git add *`, `git commit *`, `git switch *`, `git fetch *`;
  - `git push -u origin m*`, `git push -u origin fix/*`;
  - `npm run *`, `npm test`, `npx vitest *`.
- **Ask:** `mcp__github__merge_pull_request` (2026-11-22; it was a deny rule from #64).
- `gh api` merges have no rule here; `production-gate.mjs` turns the one allowed shape into a permission prompt (2026-12-01).
- **Hooks:** a PostToolUse hook on `Edit|Write|MultiEdit` runs `no-placeholders.mjs`; a PreToolUse hook on `Bash|PowerShell` runs `production-gate.mjs`; a PreToolUse hook on `mcp__.*` runs `mcp-gate.mjs`.

**`.claude/hooks/mcp-gate.mjs`** (#64, revised 2026-11-22):
- blocks auto-merge, Vercel deploy, promote, rollback, alias and rolling-release tools, and GitHub file writes with no branch or a guarded branch;
- lets `merge_pull_request` through to a permission prompt only for `privlin-lgtm/cited-rag-agent`, `merge_method: "merge"`, and an open, non-draft, non-fork PR, read with `gh api` (any base since 2026-12-01; `sandbox` only before); `expectedHeadSha` must equal the PR's head, so GitHub refuses the merge if the head moves, and the prompt names the PR title and pinned head. Any failure in the check, including `gh` failing or answering nothing, blocks; another MCP server's `merge_pull_request` is blocked. The PR check is shared with `production-gate.mjs` in `merge-check.mjs`. Tests: `scripts/mcp-gate.test.ts`.

**`.claude/hooks/no-placeholders.mjs`:** as in the vibe-coding-mvp-workflow skill (Phase 3a step 4).
- It checks only the added text of `.ts`, `.tsx`, `.js`, `.mjs` and `.sql` files.
- It fails with exit 2 on a `TODO`/`FIXME` comment, `not implemented` or `implement later`.

**`.claude/hooks/production-gate.mjs`:** as in the skill, with quoted text ignored, extended to:
- block `git push` to `master`, `main`, `sandbox` or `qa`, whether named explicitly or as a bare push or `HEAD` push while on one of those branches;
- block `gh pr merge` (also with flags before `merge`), auto-merge, GraphQL merges and branch merges, and GraphQL calls that read their query from a file or a variable, or that share a command with `--input`, a curl upload (`-T`), or a curl body that starts with `@` or a variable (the word `graphql` anywhere after `gh api` counts as a GraphQL call);
- turn `gh api -X PUT repos/privlin-lgtm/cited-rag-agent/pulls/<n>/merge -f merge_method=merge -f sha=<40-hex head>`, as a command of its own, into the same permission prompt and PR check as `mcp-gate`, and block any other `gh api` call or `api.github.com` URL whose text names a PR's merge endpoint, also with the PR number in a variable (2026-12-01, widened 2027-01-02). It reads only the command's text, so a route hidden in a script, in quotes or behind a variable path gets past it; tests: `scripts/production-gate.test.ts`;
- block `vercel` with `--prod`, `promote`, `rollback` or `alias`;
- block any command that sets `VERCEL_ENV=production`.

The message tells the agent to push a named branch and open a PR.

**`.claude/agents/verifier.md`:**
- **Frontmatter:** `model: fable`; tools `Bash`, `Read`, `Grep`, `Glob`.
- **What it does:**
  - runs lint, typecheck, test and build;
  - from M3 on, starts the app and exercises the changed flow at 1280 and 390 px with Playwright;
  - compares results with the Proof section of `plan.md` and with `spec.md`;
  - reports the commands, their output and every mismatch.
- **Limits:** it edits nothing.

**`.claude/agents/architect.md`:**
- **Frontmatter:** `model: fable`; tools `Read`, `Grep`, `Glob`, `Bash`.
- **When it's used:** after the same test fails twice, and for M3's agent-loop design.
- **What it does:** reads the failing output and the relevant code, then returns a diagnosis and a numbered fix plan.
- **Limits:** it edits nothing.

**Also in M1:**
- **`.gitattributes`:** `* text=auto eol=lf`.
- **`.gitignore`:** `node_modules/`, `.next/`, `.env`, `.env*.local`, `.claude/worktrees/`, `.claude/settings.local.json`, `coverage/`, `next-env.d.ts`, `*.tsbuildinfo` (generated by `next build` and incremental `tsc`).
- **`.worktreeinclude`:** `.env.local`.
- **`.env.example`:** key names, with safe defaults `ANTHROPIC_MODEL=claude-sonnet-5-6`, `DAILY_ANTHROPIC_BUDGET_USD=1.00` and `APP_ENV=local`; every other value blank.
- **`lib/env.ts`:** validates eight runtime variables (`DATABASE_URL`, `VOYAGE_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `DAILY_ANTHROPIC_BUDGET_USD`, `IP_HASH_SECRET`, `CRON_SECRET`, `APP_ENV`). `MIGRATION_DATABASE_URL` is read only by `scripts/migrate.ts`, never by the app. A blank value fails validation; blank is not unset.
- **`vercel.json`:** `regions: ["fra1"]` and `git.deploymentEnabled.master: false`. The second takes effect only once M5 promotes it to `master`, so production deploys come from the pipeline from the start.
- **`ci.yml`:** on every PR and on pushes to `sandbox`, `qa` and `master`, runs `npm ci`, lint, typecheck, test and build. It runs on Node 24, which Vercel uses too.
- **`dependabot.yml`:** weekly npm updates, with the two PGlite packages in one group and TypeScript major versions ignored, and weekly GitHub Actions updates.
- **Home page in M1:** the app name, a one-line description, the environment badge, and links to the intent, spec and plan on GitHub.

## CLAUDE.md constraint block (from the planning brief; replaced in CLAUDE.md on 17 Nov 2026, kept for history)
```
[CRITICAL DESIGN & LANGUAGE CONSTRAINTS]
Target Model: Opus 5.5

1. Output Format: Start directly with the code block. Omit all introductory text, markdown explanations, and post-code summaries. The only text after the code is a two-line footer: files touched, and the test/build result.
2. Zero Commentary: Remove all inline comments, JSDoc, XML documentation, and headers unless a line uses an entirely opaque hack.
3. Failure Handling: Never swallow exceptions. Validate inputs at the edge (request handlers, external-API and payment boundaries); let everything else throw. No speculative try/catch, no catch-log-and-continue.

4. Stack-Specific Rules:
   - React / Next.js: Write compact, idiomatic functional components. Prefer short-circuiting (&&) and ternary operators for conditional rendering unless nesting hurts readability. Do not split logic into premature custom hooks or isolated helper functions unless explicitly requested. Avoid verbose inline styles or excessive nested divs.
   - Node.js: Use modern, dense ES module syntax (async/await, object destructuring, optional chaining). Strip out speculative, multi-layered try/catch middleware or verbose logging blocks. Focus strictly on the happy path execution, subject to rule 3.
   - .NET: Use modern C# features to minimize lines (e.g., file-scoped namespaces, top-level statements, primary constructors, expression-bodied members, and LINQ). Prefer not to generate heavy interface abstractions, separate DTO mappings, or boilerplate setup code unless the prompt explicitly demands them or a type has more than one consumer.
```
