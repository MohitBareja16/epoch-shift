# EpochShift — System Architecture

## 1. High-Level Flow

```mermaid
flowchart TD
  CLI["CLI Entry (start / resume / report / status)"] --> LOCK["Single-Controller Lockfile (shift.lock)"]
  LOCK --> SCHED["Shift Scheduler (duration & iteration budget)"]
  SCHED --> WF["Omega Checkpointed Workflow (one workflow per experiment)"]

  subgraph WF["Omega Durable Pipeline — atomic checkpoint after every step"]
    direction TB
    S1["1. Analyst Agent (Omega)<br/>Reads history + memory → proposes 1 hypothesis"] --> S2["2. Engineer (tirion --prompt)<br/>Edits allowed file(s) in isolated git worktree"]
    S2 --> S3["3. Scope & Syntax Guard (code)<br/>git diff allowlist + python syntax check"]
    S3 --> S4["4. RunnerAdapter (LocalRunner / KaggleRunner)<br/>submit() → save handle → poll() → fetchArtifacts()"]
    S4 --> S5["5. Deterministic Verifier (code)<br/>finite metrics + split_hash + seed + min_delta"]
    S5 -->|beat best_score| S6["6. SonarQube Cloud Gate<br/>push branch → draft PR → poll exact commit SHA"]
    S3 -->|blocked| REC["Record: write receipt (or schedule a revision)"]
    S4 -->|runner failed| REC
    S5 -->|no gain / invalid| REC
    S6 -->|gate OK| READY["READY_FOR_REVIEW (update best_score, never merge)"]
    S6 -->|gate ERROR & revisions left: new run| S2
    S6 -->|red after retry / unreachable| BLOCKED["BLOCKED_GATE (keep evidence, human decides)"]
    READY --> REC
    BLOCKED --> REC
  end

  REC --> LOG["runs/<shift-id>/events.jsonl + receipts/"]
  LOG --> RPT["Morning Editor Agent (Omega)<br/>Generates report.html (graphs) + report.md"]
```

---

## 2. The 4-Role Crew & Strict Boundaries

Every agent has an explicit ceiling. Safety is enforced in **code**, not just system prompts.

| Role | Implementation | What It Decides | What It Can **NEVER** Do |
| :--- | :--- | :--- | :--- |
| **Analyst** | Omega agent (`omega-sdk` / `omega-core`) + Omega Memory | Interprets past run receipts, overfitting gap, plateau signals; proposes **one** concrete single-variable ML hypothesis. | Edit files, run shell commands, override `best_score`, skip the verifier, or repeat an already-tried hypothesis hash. |
| **Engineer** | Headless **Tirion** worker (`tirion --prompt`) via supervised CLI wrapper (`CommandSubagentRunner` pattern from Omega Recipe 52) | Reads allowed training file(s) + structured hypothesis brief (and optional failure feedback on retry #1); writes the code change inside its isolated `git worktree`. | Touch `main`, edit the frozen evaluator/split script, commit secrets, push PRs, run outside the worktree, or modify `runs/`. |
| **Gatekeeper** | **Deterministic TypeScript code** + `RunnerAdapter` + SonarQube Cloud API | Enforces file allowlist, syntax check, `split_hash`, finite metrics, `min_delta`, draft PR creation, and exact-commit SonarQube Quality Gate polling. | Auto-merge any PR, treat unreachable/pending SonarQube as `OK`, invent missing metrics, or let an LLM override a failed check. |
| **Morning Editor** | Omega agent reading **only** recorded JSONL logs + receipts + diffs | Produces human-readable narrative, honest failure analysis, and prioritized *"What to review first today"* summary wrapped around code-rendered charts. | Fabricate metrics, drop failed/blocked runs from the summary, or claim a candidate is `READY_FOR_REVIEW` without a receipt + green gate. |

---

## 3. Repository Directory Layout

```text
my-night-shift/
├── .agents/skills/          # Official Omega skills (already installed & validated)
├── .omega/                  # Scaffolded Omega metadata & first-run proof
├── docs/                    # Pre-build specs (PRD, Architecture, Contracts, etc.)
├── src/
│   ├── cli.ts               # Entry: start | resume | report | status | drill
│   ├── config.ts            # Config schema validation & loader
│   ├── lock.ts              # Single-controller lockfile with stale-PID takeover
│   ├── logger.ts            # Append-only timestamped JSONL audit logger
│   ├── checkpoint.ts        # Atomic temp+fsync+rename checkpoint store
│   ├── worktree.ts          # Git worktree create/diff/cleanup/branch isolation
│   ├── types.ts             # Shared TypeScript interfaces (from CONTRACTS.md)
│   ├── crew/
│   │   ├── workflow.ts      # DurableWorkflow: shift checkpoint, attempts, failure receipts
│   │   ├── experiment-workflow.ts # Omega graph, step tools and Omega checkpoint file
│   │   ├── analyst.ts       # Analyst Omega agent + duplicate hypothesis filter
│   │   ├── engineer.ts      # Supervised headless Tirion worker (tirion --prompt)
│   │   └── morning-editor.ts# Morning Editor Omega agent
│   ├── runners/
│   │   ├── adapter.ts       # RunnerAdapter interface
│   │   ├── local-runner.ts  # Local Python subprocess runner + PID re-attach
│   │   └── kaggle-runner.ts # Kaggle CLI runner (push / status / output)
│   ├── gates/
│   │   ├── verifier.ts      # Deterministic ML metric, split_hash & scope verifier
│   │   ├── sonarqube.ts     # SonarQube Cloud exact-commit Quality Gate client
│   │   └── github-pr.ts     # Safe draft PR creator/updater via `gh` CLI
│   └── report/
│       ├── charts.ts        # Pure-TS inline SVG chart generator (no CDN needed)
│       └── render.ts        # Generates report.html + report.md from receipts
├── target/                  # Self-contained ML target problem
│   ├── data/                # Local dataset (or fetch script; never commit huge binaries)
│   ├── prepare_split.py     # FROZEN — generates deterministic CV folds + split_hash
│   ├── evaluate.py          # FROZEN — computes metrics JSON + verifies split_hash
│   ├── run_experiment.py    # FROZEN — runs train.py, then score.py
│   ├── diagnostics.py       # FROZEN — evaluation curves for the report, binned only
│   ├── explain.py           # FROZEN — learning curve and feature importance notes
│   ├── score.py             # FROZEN — recomputes the score from out-of-fold predictions
│   ├── train.py             # EDITABLE BY TIRION — baseline model & feature pipeline
│   └── requirements.txt     # Pinned target deps
├── runs/                    # Tracked shift evidence (6+ hr log, receipts, reports)
│   └── <shift-id>/
│       ├── shift.lock       # Runtime only (ignored by git)
│       ├── checkpoint.json  # Durable workflow & active runHandle state
│       ├── omega/           # Omega checkpoint per run attempt (ids and statuses only)
│       ├── events.jsonl     # Append-only timestamped audit log
│       ├── baseline.json    # Frozen run-000 score, split_hash, seed
│       ├── receipts/        # One JSON receipt per experiment run
│       ├── artifacts/       # Run outputs / logs / metrics JSON
│       ├── report.html      # Self-contained HTML Morning Report with graphs
│       └── report.md        # Markdown digest
├── test/                    # Unit & offline tests (zero API keys needed)
├── epochshift.config.json   # Shift configuration
├── sonar-project.properties # Optional explicit SonarQube exclusions (never weakens gate!)
├── LICENSE                  # MIT
└── README.md                # Docs, setup, secondary AI tool disclosure
```

> **Note on `tsconfig.json`:** Update `include` to cover `src/**/*.ts` and `test/**/*.ts` when building.
> **Note on `sonar-project.properties`:** Never weaken the quality gate. Only exclude generated/binary artifacts (`runs/**/artifacts/**`, `node_modules/**`, `.agents/**` if needed) if they cause noise — keep all `src/` and `target/*.py` scanned!

---

## 4. Runner Architecture (`RunnerAdapter`)

Both runners implement the exact same lifecycle contract so Omega's workflow does not care where training runs:

1. **`LocalRunner`**
   * Runs `python3 target/train.py --out <artifactDir> --seed <seed>` inside the experiment worktree.
   * Launches detached/managed process with stdout/stderr redirected to `artifactDir/train.log` and immediately saves `{ pid, startedAt, artifactDir }` into `checkpoint.json`.
   * On crash recovery (`reattach()`): checks if `pid` is still alive; if alive, resumes polling until exit; if dead with `metrics.json` present, proceeds directly to verification; if dead with no `metrics.json`, marks attempt `RUNNER_CRASHED` (never blindly re-runs without logging).
2. **`KaggleRunner`**
   * Prepares a clean staging directory with `kernel-metadata.json` (generated from config — **never** embeds secrets!) + the worktree's `train.py` + `evaluate.py`.
   * Runs `kaggle kernels push -p <stageDir>` and immediately saves `{ kernelRef, version, submittedAt }` into `checkpoint.json`.
   * Polls `kaggle kernels status <kernelRef>` at bounded intervals (exponential backoff capped at 60 s) until `complete` / `error` / `cancelAcknowledged` / timeout.
   * Fetches results via `kaggle kernels output <kernelRef> -p <artifactDir>` and verifies `metrics.json` exists.
   * On crash recovery (`reattach()`): skips `kernels push` completely and jumps straight back to `poll(kernelRef)`.
3. **Future adapters (documented, NOT implemented in v1):**
   * `ColabRunner` (blocked until Google offers headless job API), `SshGpuRunner`, `ModalRunner`, `VertexRunner`.

---

## 5. Crash Recovery & State Machine

Each attempt is one run of the Omega graph built in `src/crew/experiment-workflow.ts`:

```text
input → propose → edit → scope → train → verify → publish → gate → record → output
        (every step from propose to publish also has a "blocked" edge straight to record)
```

* The graph uses `toolStep`s with conditional edges on the step's status. Steps pass only ids and statuses.
* `AgentWorkflowRunner` writes each Omega checkpoint atomically (mode `0600`, `durability: "sync"`) to `runs/<shift-id>/omega/<runId>-a<attempt>.json`. After a crash, `resume` skips finished steps.
* `checkpoint.json` remains the record of side effects. Every step checks it and skips work already done, so if the Omega checkpoint is missing, corrupt, ahead of `checkpoint.json` or from a different graph, a fresh Omega run continues safely. The tool journal is off for this reason: an interrupted step must run again.
* A revision (after `BLOCKED_SCOPE`, `BLOCKED_INVALID_METRICS` or a SonarQube `ERROR` gate, within `maxRevisionsPerRun`) is a fresh Omega run of the next attempt. `propose` is skipped and `edit` receives the failure text.
* No step sets a timeout, so a long training job is not cut short.
* Events: `omega_workflow_started`, `omega_workflow_resumed` (attempt, completed and next step ids) and `omega_step_finished` (step id), alongside the existing events.

Every experiment (`run-XXX`) advances strictly through durable states saved atomically after **each** transition:

```text
PLANNED → HYPOTHESIS_READY → CODE_EDITED → SCOPE_CHECKED
        → RUNNING (handle persisted!) → ARTIFACTS_FETCHED
        → VERIFIED_IMPROVED | VERIFIED_DISCARDED | VERIFIED_INVALID
        → PR_OPENED → SONAR_PENDING
        → READY_FOR_REVIEW | REVISION_REQUESTED (max 1) | BLOCKED_GATE | BLOCKED_ERROR
        → RECEIPT_WRITTEN
```

* **Pull-the-plug guarantee:** Restarting reads `checkpoint.json`. Any state already completed is skipped deterministically.
  * Killed during `CODE_EDITED`? Only re-runs if no valid commit/diff receipt was persisted yet.
  * Killed during `RUNNING`? Re-attaches to `pid` (Local) or `kernelRef` (Kaggle); never launches a second job!
  * Killed during `SONAR_PENDING`? Resumes polling SonarQube for the already-pushed commit SHA; never opens a duplicate PR!
  * Killed during `RECEIPT_WRITTEN`? Advances straight to the next slot.

---

## 6. Security & SonarQube Hygiene Design

* **Subprocess safety:** Always invoke `execFile` / `spawn` with explicit argument arrays (`shell: false`) for `tirion`, `git`, `gh`, `kaggle`, and `python3`. Never interpolate LLM output into a shell string.
* **No secret leakage:** Never write tokens to `checkpoint.json`, `events.jsonl`, `receipts/`, `kernel-metadata.json`, or PR bodies. Pass credentials via environment variables only.
* **Clean Python target rules:** Explicit UTF-8 encoding (`encoding="utf-8"`), `with open(...)` context managers, typed functions, specific exception classes (no bare `except:` or swallowed `Exception`), pinned `random_state` seeds, and low cognitive complexity.
* **Clean TypeScript rules:** `strict: true`, no unused vars, no empty `catch {}`, shallow functions (split helpers cleanly), validated external JSON inputs (no blind casts).
