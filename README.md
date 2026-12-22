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

A run checkpoints every durable step. On resume, a live PID blocks a second controller; a dead PID is taken over and an already-submitted runner is reattached rather than submitted again.

## Setup and run

Requirements: Node.js `>=22.18`, Python 3, and npm. `Tirion` is required for engineer edits; GitHub CLI and SonarQube access are required for the remote draft-PR/gate workflow. The local synthetic rehearsal below skips remote PR and SonarQube actions.

```bash
npm install
npm run typecheck
npm test
npm run validate
npm run shift:start
```

Set required values in `epochshift.config.json` before starting a shift. Resume or inspect evidence with:

```bash
npm run shift:resume
npm run shift:status
npm run shift:report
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

Antigravity was used for pre-build planning and documentation. Tirion was used as the primary coding tool. Claude Code was used as a secondary tool for a pre-submission review, reliability fixes, and regression tests.
