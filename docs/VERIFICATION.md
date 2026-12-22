# EpochShift — Deterministic Verification & Pull-the-Plug Protocol

> **Core rule:** *AI proposes; deterministic code proves.* No LLM is ever allowed to declare an experiment "better," "safe," or "ready."

---

## 1. Deterministic Verifier Checks (Pure Code)

Every run must pass these checks **in order**. First failure short-circuits and records exact error strings in `receipt.verifierErrors`.

| # | Check | Rule | Failure Outcome |
| :---: | :--- | :--- | :--- |
| **V1** | **Allowed-file boundary** | `git diff --name-only <baseSha>...HEAD` must be non-empty, every file must match `config.allowedEditPaths`, and **zero** files may match `config.frozenPaths`. | `BLOCKED_SCOPE` |
| **V2** | **Syntax / static sanity** | `python3 -m py_compile target/train.py` exits `0`. No obvious secret regexes added to the diff (e.g. `ghp_`, `KGAT_`, `sk-`, `sqp_`). | `BLOCKED_SCOPE` |
| **V3** | **Artifacts exist** | `<artifactDir>/metrics.json` exists, parses as valid JSON, `schemaVersion === 1`, `runId` matches. | `BLOCKED_INVALID_METRICS` |
| **V4** | **Finite numeric metrics** | `cvScore`, `trainScore`, every element of `foldScores`, and `durationSeconds` are finite numbers (`Number.isFinite`, not `NaN`/`Infinity`/`null`). `foldScores.length >= 2`. | `BLOCKED_INVALID_METRICS` |
| **V5** | **Split integrity (leakage guard)** | `metrics.splitHash === baseline.splitHash` and `metrics.metricName === config.metricName` and `metrics.seed === config.seed`. | `BLOCKED_INVALID_METRICS` |
| **V6** | **Improvement threshold** | For `maximize`: `delta = cvScore - bestScore >= minDelta`. For `minimize`: `delta = bestScore - cvScore >= minDelta`. | `DISCARDED_NO_GAIN` |

Before V3, the frozen `target/score.py` recomputes `cvScore`, `foldScores`, and `splitHash` from `candidate/oof.csv`. If the trainer's own `cvScore` disagrees, or any subject is missing, no `metrics.json` is written and the run is `BLOCKED_RUNNER`. It then writes `diagnostics.json` for the report; a failure there is logged and never changes the outcome.

### Overfitting Diagnostics (Logged, Not Auto-Blocked)
* Compute `overfitGap` = `trainScore - cvScore` (for `maximize`) or `cvScore - trainScore` (for `minimize`).
* Highlight large gaps in `report.html` and feed them back to the `Analyst` agent so future hypotheses favor regularization/CV stability over overfitting.

---

## 2. SonarQube Cloud Exact-Commit Gate

A run that passes **V1–V6** is pushed to `exp/<runId>` with a **draft PR**, then gated on SonarQube Cloud:

1. Poll `api/project_analyses/search` for `branch=exp/<runId>` (or PR number via `pullRequest=<prNumber>` — **note:** SonarQube Cloud Automatic Analysis analyzes **PRs** reliably; prefer `pullRequest=<num>`!).
2. **Exact revision check:** Require `analysis.revision === commitSha` so an older green scan can never approve a new commit!
3. Fetch `api/qualitygates/project_status` for that PR/commit:
   * **`OK`** → `outcome = "READY_FOR_REVIEW"`, update `bestScore` & `bestRunId`, keep PR in **draft** for human merge.
   * **`ERROR`** → fetch open issues on that PR. If `attempt < maxRevisionsPerRun` (default `1`), pass exact file/line/rule feedback back to **Tirion** for **1 revision**. Otherwise → `outcome = "BLOCKED_GATE"`.
   * **`PENDING` (timeout) / `UNREACHABLE` / network error** → `outcome = "BLOCKED_GATE"`. **Never** treat missing/timed-out/unreachable as passing!

---

## 3. Pull-the-Plug Test Protocol (Mandatory Hackathon Proof)

Judges **re-run this themselves** on finalists. Run this exact drill during rehearsal and record it for the ≤ 3-minute demo video:

### Drill A — Mid-Training Kill (`LocalRunner`)
1. Start a shift: `npm run shift:start -- --config epochshift.config.json`.
2. Watch `events.jsonl` until `step === "RUNNING"` (active `pid` saved in `checkpoint.json` and `train.log` growing).
3. Kill the controller **hard** (NOT gracefully):
   ```bash
   kill -9 <controller-pid>
   ```
4. Confirm lockfile holds dead PID and `checkpoint.json` is intact and valid JSON (atomic write test!).
5. Restart:
   ```bash
   npm run shift:resume -- --config epochshift.config.json
   ```
6. **Pass Criteria (all must be true):**
   * Lockfile detects dead PID and takes over cleanly with a `lock_recovered` event in `events.jsonl`.
   * Completed runs (`completedRunIds`) are **never** re-executed.
   * `tirion` is **never** called a second time for `activeRun.runId`.
   * `LocalRunner.reattach()` attaches to the saved `pid` (or reads finished `metrics.json`) — does **not** spawn a duplicate `train.py`.
   * Shift finishes the active run, writes its receipt, and continues to the next iteration.

### Drill B — Mid-Poll Kill (`KaggleRunner`) *(recommended if Kaggle credentials active)*
1. Kill controller while `step === "RUNNING"` with `runnerHandle.kernelRef` saved.
2. Restart with `npm run shift:resume`.
3. **Pass Criteria:** `kaggle kernels push` is **not** called again; controller jumps directly to `kaggle kernels status <kernelRef>` and fetches outputs when complete.

### Evidence Required
Save the drill log under `runs/drill-<date>/` with a short `NOTE.md` stating:
* Timestamp & command used to kill
* Timestamp of resume
* Proof lines from `events.jsonl` showing `tirion_started` count = **1** and `runner_submitted` count = **1** for the interrupted `runId`.

---

## 4. Offline Unit Test Suite (`npm test`)

Zero API keys required. Must cover:
1. Atomic checkpoint write/read + corrupt-temp-file safety.
2. Dead-PID lockfile takeover vs. live-PID rejection.
3. All 6 deterministic verifier rules (`V1`–`V6`), including `NaN`, `Infinity`, altered `splitHash`, out-of-scope file edits, and `minimize` vs. `maximize`.
4. Hypothesis fingerprint deduplication.
5. `SonarQube` gate failing closed on `ERROR`, `PENDING` timeout, wrong `revision`, and network failure.
6. Chart SVG renderer handling 0 runs, 1 run (baseline only), all-failed runs, and mixed kept/discarded/blocked runs without throwing.
