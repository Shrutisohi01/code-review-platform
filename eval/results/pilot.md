# Review quality evaluation

Run: 2026-11-29T18:55:33.852Z. Model: typesafe-ai/jev-1.14.0. 3 files, 3 JEV requests, 12 scored questions (0 ignored as ambiguous).
Cost: 3 credits, 3786 input tokens.

Rule under test: a question is flagged when JEV's choice is not `none` and P(none) < 0.5 (the app's rule). A question is a true positive when the region overlaps a labelled defect of that category.

## Question level (file x 20-line region x category)

| Slice | TP | FP | FN | TN | Precision | Recall | False positive rate |
|---|---|---|---|---|---|---|---|
| All categories | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |
| bug | 0 | 1 | 0 | 2 | 0% (95% CI 0%-79%, n=1) | n/a | 33% |
| maintainability | 0 | 1 | 0 | 2 | 0% (95% CI 0%-79%, n=1) | n/a | 33% |
| performance | 0 | 0 | 0 | 3 | n/a | n/a | 0% |
| security | 1 | 0 | 0 | 2 | 100% (95% CI 21%-100%, n=1) | 100% (95% CI 21%-100%, n=1) | 0% |

F1 overall: 0.50. AUC of score = 1 - P(none): 1.00 (0.5 is chance, 1.0 is perfect separation).

## Region level, any category

| Slice | TP | FP | FN | TN | Precision | Recall | False positive rate |
|---|---|---|---|---|---|---|---|
| Region has a defect and any category flagged it | 1 | 0 | 0 | 2 | 100% (95% CI 21%-100%, n=1) | 100% (95% CI 21%-100%, n=1) | 0% |

## Files with at least one flag

- Buggy files: 100% (95% CI 21%-100%, n=1)
- Fixed twins: 0% (95% CI 0%-79%, n=1)
- Clean controls: 0% (95% CI 0%-79%, n=1)

## Matched pairs (buggy caught in its category AND fixed twin left unflagged)

1 of 1 pairs discriminated; buggy version caught in 1; fixed twin completely unflagged in 1.

| Pair | Buggy caught | Fixed twin unflagged | Fixed unflagged in the defect's category |
|---|---|---|---|
| sec-sqli | yes | yes | yes |

## Threshold sweep (flag when 1 - P(none) >= t, ignoring the choice)

| t | TP | FP | FN | TN | Precision | Recall | False positive rate |
|---|---|---|---|---|---|---|---|
| 0.1 | 1 | 6 | 0 | 5 | 14% (95% CI 3%-51%, n=7) | 100% (95% CI 21%-100%, n=1) | 55% |
| 0.2 | 1 | 6 | 0 | 5 | 14% (95% CI 3%-51%, n=7) | 100% (95% CI 21%-100%, n=1) | 55% |
| 0.3 | 1 | 4 | 0 | 7 | 20% (95% CI 4%-62%, n=5) | 100% (95% CI 21%-100%, n=1) | 36% |
| 0.4 | 1 | 3 | 0 | 8 | 25% (95% CI 5%-70%, n=4) | 100% (95% CI 21%-100%, n=1) | 27% |
| 0.5 | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |
| 0.6 | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |
| 0.7 | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |
| 0.8 | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |
| 0.9 | 1 | 2 | 0 | 9 | 33% (95% CI 6%-79%, n=3) | 100% (95% CI 21%-100%, n=1) | 18% |

## Severity of flagged questions

| Ground truth | Severity | Count |
|---|---|---|
| negative | high | 1 |
| negative | critical | 1 |
| positive | critical | 1 |

## False positives (2)

- sec-sqli-buggy lines 1-13 bug: critical, P(none)=0.02
- sec-sqli-buggy lines 1-13 maintainability: high, P(none)=0.03

## Missed defects (0)

