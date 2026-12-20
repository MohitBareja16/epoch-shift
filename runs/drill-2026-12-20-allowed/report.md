# Good morning — drill-2026-12-20-allowed

Window: 2026-12-20T14:25:28.445Z → 2026-12-20T14:29:59.849Z (0.08 hours; LocalRunner)

- **Best CV:** 0.7585 → 0.7585 (0.0000)
- **Runs:** 0 ready / 0 discarded / 2 blocked
- **SonarQube:** 0 passed / 3 blocked
- **Crash recoveries:** 1

## Needs You Today
- Review blocked experiment evidence
- Choose one bounded follow-up hypothesis

## Morning Brief
Review the verified outcomes and investigate the blocked experiment before continuing.

## Experiment Leaderboard
| Run | Hypothesis | CV | Δ | Gap | Status | Receipt / PR |
|---|---|---:|---:|---:|---|---|
| run-000 | Baseline | 0.7585 | 0.0000 | 0.0224 | BASELINE | [receipt](receipts/run-000.json) |
| run-001-allowed | LocalRunner rehearsal run-001-allowed | 0.7585 | 0.0000 | 0.0224 | BLOCKED_SCOPE | [receipt](receipts/run-001-allowed.json) |
| run-002-allowed | LocalRunner rehearsal run-002-allowed | 0.7585 | 0.0000 | 0.0224 | BLOCKED_SCOPE | [receipt](receipts/run-002-allowed.json) |

## What Went Wrong
- run-001-allowed — BLOCKED_SCOPE: V1 scope check failed: changed=0, outOfScope=, frozen=; V6 improvement 0 is below minDelta 0.01
- run-002-allowed — BLOCKED_SCOPE: V1 scope check failed: changed=0, outOfScope=, frozen=; V6 improvement 0 is below minDelta 0.01

## Crash Recovery & Audit Integrity
Events: 8; lock takeovers: 1; split hashes: 8ea7045b005731f93ec525a780e129e729e2d3fa54d3ee47c7fd12b9f5fec16c; duplicate Tirion runIds: none.

## Next Night's Queue
- Review blocked experiment evidence
- Choose one bounded follow-up hypothesis
