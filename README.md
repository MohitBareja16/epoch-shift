# EpochShift

Every ML team babysits experiments at night: start a run, wait, compare, forget what was tried.

EpochShift does that shift. It proposes one change, Tirion edits the code, Kaggle trains it, a frozen scorer checks it, SonarQube gates it, and only real gains become draft PRs for a person to review.

[Watch the demo video](https://youtu.be/YWBWaPEYBjI) (2 min 46 s).

It is a local-first, crash-resumable experiment controller for improving survival-analysis models. It runs one bounded hypothesis at a time and isolates edits in `exp/<runId>` worktrees. Every candidate is scored against a frozen baseline. Checkpoints, append-only events, receipts and a morning report are kept as evidence you can review. Publication and SonarQube gates fail closed. Synthetic LocalRunner rehearsals can run without publishing a PR.

## One real night

Shift `night-kaggle-20261222-b` ran from 22 to 23 December 2026, 23:24 to 06:41 IST. That is 7 h 16 min in the log. The report counts 6 h 56 min, up to the last experiment. It used the Kaggle `novartis-breastcancer` competition data. The metric is Harrell's C-index.

It ran 19 experiments: 4 accepted, 15 with no gain, 0 blocked. There were no crashes. The score went from a baseline of 0.6054 to a best of 0.6238.

| Run | Change | Score | Folds improved | Draft PR |
|---|---|---:|---:|---|
| run-001 | Reduce boosting iterations from 60 to 25 | 0.6131 | 3 of 5 | [PR 4](https://github.com/MohitBareja16/epoch-shift/pull/4) |
| run-004 | Reduce `max_leaf_nodes` from 7 to 3 | 0.6180 | 4 of 5 | [PR 5](https://github.com/MohitBareja16/epoch-shift/pull/5) |
| run-011 | Average 25 copies of the 3-leaf boosting model, each fitted on 80% of the training rows | 0.6209 | 2 of 5 | [PR 6](https://github.com/MohitBareja16/epoch-shift/pull/6) |
| run-017 | Fit the bagged 3-leaf boosting models to Nelson-Aalen martingale residuals instead of the binary `PROGRESS` label | 0.6238 | 2 of 5 | [PR 7](https://github.com/MohitBareja16/epoch-shift/pull/7) |

Evidence from the night:

- [Morning Report (HTML)](runs/night-kaggle-20261222-b/report.html). GitHub shows HTML as source, so download the file and open it in a browser.
- [Morning Report (Markdown)](runs/night-kaggle-20261222-b/report.md), which reads fine on GitHub.
- [Event stream](runs/night-kaggle-20261222-b/events.jsonl)
- [Run receipts](runs/night-kaggle-20261222-b/receipts/)

## What to know before trusting it

- The gain is small. The 95% interval for the best score is 0.601 to 0.645, which includes the baseline.
- All 19 runs were scored on the same folds with one seed.
- The last two accepted changes improved only 2 of 5 folds. PR 7 is not merged. It needs another seed first.
- run-018 scored 0.6250, but its gain of 0.0011 was below the 0.002 minimum, so it was not accepted.
- About 380 minutes of the night were the planned 20 minute gaps between experiments (`slotIntervalMinutes`). About 56 minutes were active work.
- run-013 gave exactly the same predictions as run-011, so that experiment did nothing.
- The first start that evening (`runs/night-kaggle-20261222`) blocked on its first experiment because one of our tests assumed 60 boosting rounds. We fixed the test in commit `ee8f827` and started again.
- The published `report.html` and `report.md` were rendered again after the shift with the new report design. They use the same log and receipts and keep the Morning Editor's original text. W&B links were removed for privacy.
- Patient-level files (`oof.csv`, `split.json`) are not committed.

## Architecture

```mermaid
flowchart LR
  CLI[CLI / resume] --> Lock[PID lock]
  CLI --> Checkpoint[Atomic checkpoint]
  CLI --> Analyst[Analyst + file memory]
  Analyst --> Engineer[Tirion engineer]
  Engineer --> Worktree[Isolated exp/<runId> worktree]
  Worktree --> Runner[LocalRunner or KaggleRunner]
  Runner --> Verify[Deterministic verifier]
  Verify --> GitHub[Draft PR gate]
  GitHub --> Sonar[Exact-revision SonarQube gate]
  Verify --> Evidence[JSONL events + receipts]
  Sonar --> Evidence
  Evidence --> Report[HTML + Markdown Morning Report]
  Checkpoint --> CLI
```

Each candidate is built on the best accepted run so far, so gains accumulate; its draft PR against `main` therefore contains the accepted changes before it. The Analyst and Morning Editor run on the Omega runtime with Tirion as their model provider, and their Omega run and trace IDs are written to `events.jsonl`.

The editable `target/train.py` does not grade itself: the frozen `target/run_experiment.py` and `target/score.py` load labels and folds before it starts, then recompute the score from its out-of-fold predictions. It also writes `diagnostics.json`, the binned ROC, precision-recall, calibration and survival curves shown in the Morning Report. This catches a wrong or inflated score. It cannot detect every form of leakage inside the features, so review the diff before merging.

Each experiment is an Omega workflow (`src/crew/experiment-workflow.ts`, run by `AgentWorkflowRunner`): propose, edit, scope, train, verify, publish, gate, record. A step that blocks the run routes straight to record. A revision is a new Omega run of the next attempt, in which finished work such as the proposal is skipped and the failure text goes back to Tirion at edit.

Two checkpoints are kept. `checkpoint.json` is the durable record of side effects (hypothesis, commit, runner handle, draft PR) and is saved inside the step as soon as each exists. Omega's checkpoint, `runs/<shift>/omega/<runId>-a<attempt>.json`, holds only ids and statuses and lets a restart skip finished steps; if it is missing, corrupt, stale or from a different graph, the run continues from `checkpoint.json`. No step has a timeout, so long Kaggle training is not cut short.

On resume, a live PID blocks a second controller; a dead PID is taken over and an already-submitted runner is reattached rather than submitted again.

## Setup and run

Requirements: Node.js `>=22.18`, Python 3, and npm. `Tirion` is required for engineer edits; GitHub CLI and SonarQube access are required for the remote draft-PR/gate workflow. The local synthetic rehearsal below skips remote PR and SonarQube actions.

```bash
npm install
npm run typecheck
npm test
npm run test:target
npm run validate
npm run shift:start
```

Set required values in `epochshift.config.json` before starting a shift. Resume or inspect evidence with:

```bash
npm run shift:resume
npm run shift:status
npm run shift:report
```

### Learning during the night

Before each idea, the Analyst receives what every finished run changed, measured and taught, which kinds of idea have paid off, and the current model's learning curve and top features. Outcomes are also stored in Omega memory. Each idea names the runs it came from (`basedOnRuns`), which the report shows. The Engineer receives the problems that blocked earlier runs, so it can avoid repeating them.

### Weights & Biases

Set `wandb.enabled` in `epochshift.config.json` and run `wandb login` once. After every run the controller uploads scores, fold scores, the learning curve and evaluation charts, grouped by shift, plus one overview run for the night. Uploads happen from the controller because Kaggle kernels run without internet. An outage never stops a shift; missed runs are sent after the next one. To upload an older shift:

```bash
npm run shift:wandb -- --shift <shift-id>
```

Only aggregates are sent: no patient rows, predictions, source code, hostname or git details. Feature names, idea text and draft PR links are included.

Preview the Morning Report with clearly labelled demo data, written outside `runs/`:

```bash
npm run report:demo
```

Run a two-iteration synthetic-data LocalRunner rehearsal, including a controller kill/resume drill:

```bash
npm run drill
```

## Pull-the-plug proof and Morning Report

The rehearsal note records the controller PID killed with `SIGKILL` while the first LocalRunner iteration was `RUNNING`, dead-PID lock recovery, and one runner submission followed by reattachment (no duplicate submission). This local-only run deliberately makes zero Tirion calls; the workflow-resume unit test separately asserts that resume makes no second editor call. The receipt identifies the local-only rehearsal gate as skipped rather than claiming a remote PR or SonarQube pass.

The real night above had no crash. On 23 December we killed a live Kaggle shift (`runs/video-demo`) with `kill -9` during training and resumed it. The log shows `lock_recovered`, `omega_workflow_resumed` and one `runner_submitted` for run-001. See the [event log](runs/video-demo/events.jsonl) and [receipts](runs/video-demo/receipts/). `npm run drill` repeats the test locally on synthetic data without Kaggle.

- [Pull-the-plug proof note](runs/drill-2026-12-20-allowed/NOTE.md)
- [Morning Report (HTML)](runs/drill-2026-12-20-allowed/report.html)
- [Morning Report (Markdown)](runs/drill-2026-12-20-allowed/report.md)
- [Event stream](runs/drill-2026-12-20-allowed/events.jsonl)
- [Run receipts](runs/drill-2026-12-20-allowed/receipts/)

## License and AI disclosure

This project is released under the MIT License; see [`LICENSE`](LICENSE).

Tirion is the main coding tool. It wrote the controller, runners, verifier, SonarQube gate, crew and the Omega workflow engine, and during a shift it makes every experiment edit. Antigravity was used for planning and documentation before the build. Claude Code was the second tool: it reviewed the project and wrote the independent scorer, reliability fixes, learning from finished runs, Weights & Biases tracking, the evaluation charts and the first rebuild of the morning report. It also wrote task specifications for Tirion and tested Tirion's work. Tirion also designed and wrote the current morning report and this README update, and made the commit. Tirion ran on OpenAI models through ChatGPT, then from 22 December 2026 mostly on Claude models through a Claude plan, and on an OpenAI model again for the drill command.
