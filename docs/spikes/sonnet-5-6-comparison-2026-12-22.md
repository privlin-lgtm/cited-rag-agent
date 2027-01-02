# Comparison: Sonnet 5.5 against Sonnet 5.6, 22 Dec 2026

**Result: move the app to Sonnet 5.6.** It answered as well as Sonnet 5.5, at about the same cost and a little faster, with fewer steps that show no reason. Four of its 46 answers had a small text glitch.

## What was compared

One run of `npm run compare:models` at commit af3a5dd: all 46 questions in [evals/questions.json](../../evals/questions.json), each asked once of both models through the app's own agent loop on Sandbox. Sonnet 5.6 ran at effort `low`. The run cost $3.03.

## Results

| Measure | Sonnet 5.5 | Sonnet 5.6 |
| --- | --- | --- |
| Answers right / partly / wrong | 45 / 1 / 0 | 45 / 1 / 0 |
| Right source cited | 35/36 | 34/36 |
| Citations that pass the check | 257/257 | 220/220 |
| Errors, refusals, cut-off answers | 0 | 0 |
| Answers with a text glitch | 0 | 4 |
| Cost per question (highest) | $0.0339 ($0.0792) | $0.0319 ($0.0887) |
| Latency, median / 95th percentile | 8.2 s / 18.9 s | 7.2 s / 13.1 s |
| Steps with no reason shown | 49/107 | 12/74 |

- **Partly right:** 5.5 on `mojaloop-find-bank` (says the documents don't cover phone numbers; they give an MSISDN example), 5.6 on `mojaloop-transfer-phases` (says it did not retrieve the final steps).
- **Right source missed:** `table-small-sender-domestic` on both models, `table-business-sender` on 5.6. All three answers are right but cite another page.
- **Not covered:** both models said so on all 10 questions the documents don't answer.
- **Text glitches on 5.6:** a missing space in `strong-customer-authentication`, `mojaloop-settlement-models` and `near-psd3-sca`, and a stray half-sentence at the end of `code-psd2-article-101-complaints`.

## Caveats

- Claude marked the answers, not blind, and nobody else has checked the marks.
- Each question ran once, so small differences are noise.
- The run did not record keyword fallbacks, so it can't show whether any search ran without embeddings. The script records them since this change.
- The space added before cited text and the error for an answer with no text came after the run. Neither has been tried on real Sonnet 5.6 output, and the stray half-sentence is not fixed.
- The raw answers are not in the repository. Paul has the report.
