# EpochShift

EpochShift is a local-first, crash-resumable experiment controller for improving survival-analysis models. It runs one bounded hypothesis at a time, isolates edits in `exp/<runId>` worktrees, evaluates every candidate against a frozen baseline, and keeps checkpoints, append-only events, receipts, and a morning report as reviewable evidence. External publication and SonarQube gates fail closed; synthetic LocalRunner rehearsals can be run without publishing a PR.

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
node --import tsx scripts/local-rehearsal.ts
```

## Pull-the-plug proof and Morning Report

The rehearsal note records the controller PID killed with `SIGKILL` while the first LocalRunner iteration was `RUNNING`, dead-PID lock recovery, and one runner submission followed by reattachment (no duplicate submission). This local-only run deliberately makes zero Tirion calls; the workflow-resume unit test separately asserts that resume makes no second editor call. The receipt identifies the local-only rehearsal gate as skipped rather than claiming a remote PR or SonarQube pass.

- [Pull-the-plug proof note](runs/drill-2026-12-20-allowed/NOTE.md)
- [Morning Report (HTML)](runs/drill-2026-12-20-allowed/report.html)
- [Morning Report (Markdown)](runs/drill-2026-12-20-allowed/report.md)
- [Event stream](runs/drill-2026-12-20-allowed/events.jsonl)
- [Run receipts](runs/drill-2026-12-20-allowed/receipts/)

## License and AI disclosure

This project is released under the MIT License; see [`LICENSE`](LICENSE).

Tirion is the main coding tool. It wrote the controller, runners, verifier, SonarQube gate, crew and the Omega workflow engine, and during a shift it makes every experiment edit. Antigravity was used for planning and documentation before the build. Claude Code was the second tool: it reviewed the project and wrote the independent scorer, reliability fixes, learning from finished runs, Weights & Biases tracking, the evaluation charts and the first rebuild of the morning report. It also wrote task specifications for Tirion and tested Tirion's work. Tirion ran on OpenAI models through ChatGPT, and from 22 December 2026 on Claude models through a Claude plan.
