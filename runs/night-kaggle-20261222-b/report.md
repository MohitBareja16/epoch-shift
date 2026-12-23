# The model improved from 0.6054 to 0.6238

19 experiments: 4 accepted, 15 without a gain, 0 blocked. Shift night-kaggle-20261222-b ran for 6.93 hours on KaggleRunner. Crashes recovered: 0.

- Best CV score: 0.6238 (+0.0184 over baseline, 95% interval 0.601 to 0.645)
- Accepted: 4 of 19
- SonarQube: 4 passed, 0 stopped
- Hours unattended: 6 h 56 min

## Needs you today
1. **Review the draft PR for run-017.** It scores 0.6238 and contains all 4 accepted changes on its branch. Its last change improved 2 of 5 folds. Check another seed before merging. [Open draft PR](https://github.com/MohitBareja16/epoch-shift/pull/7)
2. **Choose tonight's first experiment.** With the martingale residual target and the rest of the best model unchanged, raise boosting iterations from 25 to 40, since the earlier test of longer boosting used the binary progression label.

## Morning brief
Stopping the boosting earlier, using smaller trees and averaging many models fitted on row subsets all helped, likely because each reduced overfitting. Training on martingale residuals, which use follow-up time as well as progression status, gave the other accepted gain, though it improved only a minority of folds. Added history and text features did not earn a place, and blending in logistic regression hurt the most, likely because it was much weaker than the tree model. Further tweaks to regularization, sampling and blending brought little, so the training objective looks like the most promising lever.

## Next night's queue
- With the martingale residual target and the rest of the best model unchanged, raise boosting iterations from 25 to 40, since the earlier test of longer boosting used the binary progression label.
- Replace the fixed martingale residual target with Cox-style boosting in target/train.py, recomputing the residuals from the current predictions before each new shallow tree, with hazards estimated from training-fold rows only.
- With the martingale residual target, raise the maximum leaf count from 3 to 7 to test whether the new objective can use feature interactions that did not help the binary classifier.

## What went wrong
- **No gain: 15 runs.** Cost: 36 min of run time. Discarded the change. The best score stayed where it was.
  - run-002: Scored 0.0057 worse than the best run at the time.
  - run-003: Scored 0.0015 worse than the best run at the time.
  - run-005: Gained only 0.0005; it needed at least 0.002.
  - run-006: Scored 0.0229 worse than the best run at the time.
  - run-007: Gained only 0.0003; it needed at least 0.002.
  - run-008: Scored 0.0017 worse than the best run at the time.
  - run-009: Scored 0.0038 worse than the best run at the time.
  - run-010: Scored 0.0008 worse than the best run at the time.
  - run-012: Gained only 0.0008; it needed at least 0.002.
  - run-013: Scored exactly the same as the best run at the time, so the change probably had no effect.
  - run-014: Scored 0.0005 worse than the best run at the time.
  - run-015: Scored 0.0012 worse than the best run at the time.
  - run-016: Gained only 0.0010; it needed at least 0.002.
  - run-018: Gained only 0.0011; it needed at least 0.002.
  - run-019: Scored 0.0026 worse than the best run at the time.

## How the night learned
- run-000 Starting model: Baseline. The score every experiment has to beat.
  - run-001 Reduce boosting iterations from 60 to 25: Accepted. Beat the best score and passed the SonarQube gate.
    - run-002 Require at least 50 samples per leaf: No gain. Scored 0.0057 worse than the best run at the time.
    - run-003 Add the earliest day from each prior-treatment history: No gain. Scored 0.0015 worse than the best run at the time. Also drew on run-002.
      - run-010 Add per-subject record counts for the prior-treatment tables: No gain. Scored 0.0008 worse than the best run at the time. Also drew on run-004, run-005, run-007, run-009.
      - run-013 One-hot encode the low-cardinality text columns of train.csv: No gain. Scored exactly the same as the best run at the time, so the change probably had no effect. Also drew on run-005, run-007, run-010, run-011, run-012.
    - run-004 Reduce max_leaf_nodes from 7 to 3: Accepted. Beat the best score and passed the SonarQube gate. Also drew on run-002, run-003.
      - run-005 Raise boosting iterations from 25 to 40 with 3-leaf trees: No gain. Gained only 0.0005; it needed at least 0.002. Also drew on run-001.
      - run-006 Average the 3-leaf boosting model with a strongly regularized logistic regression: No gain. Scored 0.0229 worse than the best run at the time. Also drew on run-005, run-002, run-003.
      - run-008 Down-weight non-progressors with short follow-up (censoring-aware sample weights): No gain. Scored 0.0017 worse than the best run at the time. Also drew on run-005, run-007.
      - run-009 Reduce max_leaf_nodes from 3 to 2 (additive stumps): No gain. Scored 0.0038 worse than the best run at the time. Also drew on run-001, run-005, run-007.
      - run-017 Fit the bagged 3-leaf boosting models to Nelson-Aalen martingale residuals instead of the binary PROGRESS label: Accepted. Beat the best score and passed the SonarQube gate. Also drew on run-008, run-011, run-013, run-016.
        - run-018 Average the martingale-residual regressor with the bagged PROGRESS classifier: No gain. Gained only 0.0011; it needed at least 0.002. Also drew on run-011, run-006.
        - run-019 Fit the bagged 3-leaf regressors to deviance residuals instead of martingale residuals: No gain. Scored 0.0026 worse than the best run at the time. Also drew on run-018, run-016, run-012.
    - run-007 Sample half the features at each split in the 3-leaf boosting model: No gain. Gained only 0.0003; it needed at least 0.002. Also drew on run-002, run-004, run-005.
    - run-011 Average 25 copies of the 3-leaf boosting model, each fitted on 80% of the training rows: Accepted. Beat the best score and passed the SonarQube gate. Also drew on run-004, run-006, run-007, run-009.
      - run-012 Fit each bagged 3-leaf boosting model on 50% of the training rows instead of 80%: No gain. Gained only 0.0008; it needed at least 0.002. Also drew on run-007, run-004.
    - run-014 Let the bagged boosting models handle missing values natively instead of median imputation: No gain. Scored 0.0005 worse than the best run at the time. Also drew on run-004, run-010, run-011, run-013.
    - run-015 Replace the bagged 3-leaf boosting model with a shallow random forest: No gain. Scored 0.0012 worse than the best run at the time. Also drew on run-004, run-006, run-007, run-011, run-012.
    - run-016 Shrink leaf values in the bagged 3-leaf boosting models with an L2 penalty: No gain. Gained only 0.0010; it needed at least 0.002. Also drew on run-002, run-004, run-009, run-011.

## Training results
Baseline 0.6054, best 0.6238.
- +0.0077 Reduce boosting iterations from 60 to 25 (run-001)
- +0.0049 Reduce max_leaf_nodes from 7 to 3 (run-004)
- +0.0029 Average 25 copies of the 3-leaf boosting model, each fitted on 80% of the training rows (run-011)
- +0.0029 Fit the bagged 3-leaf boosting models to Nelson-Aalen martingale residuals instead of the binary PROGRESS label (run-017)

## Model evaluation
run-017: AUC 0.627, average precision 0.640, 1146 held-out predictions.

## Experiment leaderboard
| Run | What was tried | Result | Score | Change | Folds up | Links |
|---|---|---|---:|---:|---:|---|
| run-017 | Fit the bagged 3-leaf boosting models to Nelson-Aalen martingale residuals instead of the binary PROGRESS label | Accepted | 0.6238 | +0.0029 | 2/5 | [receipt](receipts/run-017.json) · [PR](https://github.com/MohitBareja16/epoch-shift/pull/7) |
| run-011 | Average 25 copies of the 3-leaf boosting model, each fitted on 80% of the training rows | Accepted | 0.6209 | +0.0029 | 2/5 | [receipt](receipts/run-011.json) · [PR](https://github.com/MohitBareja16/epoch-shift/pull/6) |
| run-004 | Reduce max_leaf_nodes from 7 to 3 | Accepted | 0.6180 | +0.0049 | 4/5 | [receipt](receipts/run-004.json) · [PR](https://github.com/MohitBareja16/epoch-shift/pull/5) |
| run-001 | Reduce boosting iterations from 60 to 25 | Accepted | 0.6131 | +0.0077 | 3/5 | [receipt](receipts/run-001.json) · [PR](https://github.com/MohitBareja16/epoch-shift/pull/4) |
| run-018 | Average the martingale-residual regressor with the bagged PROGRESS classifier | No gain | 0.6250 | +0.0011 | 3/5 | [receipt](receipts/run-018.json) |
| run-016 | Shrink leaf values in the bagged 3-leaf boosting models with an L2 penalty | No gain | 0.6219 | +0.0010 | 3/5 | [receipt](receipts/run-016.json) |
| run-012 | Fit each bagged 3-leaf boosting model on 50% of the training rows instead of 80% | No gain | 0.6217 | +0.0008 | 2/5 | [receipt](receipts/run-012.json) |
| run-019 | Fit the bagged 3-leaf regressors to deviance residuals instead of martingale residuals | No gain | 0.6212 | −0.0026 | 1/5 | [receipt](receipts/run-019.json) |
| run-013 | One-hot encode the low-cardinality text columns of train.csv | No gain | 0.6209 | +0.0000 | 0/5 | [receipt](receipts/run-013.json) |
| run-014 | Let the bagged boosting models handle missing values natively instead of median imputation | No gain | 0.6204 | −0.0005 | 3/5 | [receipt](receipts/run-014.json) |
| run-015 | Replace the bagged 3-leaf boosting model with a shallow random forest | No gain | 0.6197 | −0.0012 | 3/5 | [receipt](receipts/run-015.json) |
| run-005 | Raise boosting iterations from 25 to 40 with 3-leaf trees | No gain | 0.6185 | +0.0005 | 3/5 | [receipt](receipts/run-005.json) |
| run-007 | Sample half the features at each split in the 3-leaf boosting model | No gain | 0.6183 | +0.0003 | 1/5 | [receipt](receipts/run-007.json) |
| run-010 | Add per-subject record counts for the prior-treatment tables | No gain | 0.6171 | −0.0008 | 0/5 | [receipt](receipts/run-010.json) |
| run-008 | Down-weight non-progressors with short follow-up (censoring-aware sample weights) | No gain | 0.6162 | −0.0017 | 2/5 | [receipt](receipts/run-008.json) |
| run-009 | Reduce max_leaf_nodes from 3 to 2 (additive stumps) | No gain | 0.6141 | −0.0038 | 1/5 | [receipt](receipts/run-009.json) |
| run-003 | Add the earliest day from each prior-treatment history | No gain | 0.6115 | −0.0015 | 2/5 | [receipt](receipts/run-003.json) |
| run-002 | Require at least 50 samples per leaf | No gain | 0.6074 | −0.0057 | 1/5 | [receipt](receipts/run-002.json) |
| run-000 | Starting model | Baseline | 0.6054 | +0.0000 | — | [receipt](receipts/run-000.json) |
| run-006 | Average the 3-leaf boosting model with a strongly regularized logistic regression | No gain | 0.5950 | −0.0229 | 1/5 | [receipt](receipts/run-006.json) |

19 scored experiments were compared on the same folds, so the best CV score is likely optimistic. Confirm it with another seed before merging.

## Crash recovery and audit integrity
| Mark | Check | Result | Evidence |
|---|---|---|---|
| Pass | Receipts are readable | All readable | 20 receipts read. |
| Pass | Event log is readable | No damaged lines | 382 events in the audit log. |
| Pass | Crash recovery | Never needed | 0 lock takeovers in the audit log. |
| Pass | No Tirion edit repeated within an attempt | None repeated | Start events are unique per run and attempt. |
| Pass | Scores use one data split | Same split | Every score used split f073664cf7e2. |
| Pass | Accepted code passed SonarQube | All accepted runs passed | SonarQube passed 4 and stopped 0. |
