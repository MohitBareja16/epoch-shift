# EpochShift — Ordered Build Prompts for Tirion

Open **Tirion** inside `/home/mohitbareja/Desktop/nightshift/my-night-shift` (it already has `.agents/skills/omega-core` and your SonarQube MCP server connected) and run these prompts **one at a time**. Commit after each green slice so SonarQube Cloud continuously checks `main`.

> **Hackathon rule:** Keep **Tirion** as your primary coding tool. Always verify `npm run typecheck`, `npm test`, and the SonarQube gate before moving to the next prompt.

---

## Prompt 1 — Core Types, Config, Lock, Logger & Atomic Checkpoint
```text
Read docs/PRD.md, docs/ARCHITECTURE.md, and docs/CONTRACTS.md first, and load the omega-core skill if relevant.
Implement the core foundation for EpochShift in TypeScript (ESM, strict mode, Node >= 22.18):
1. Update tsconfig.json to include src/**/*.ts and test/**/*.ts.
2. Create src/types.ts with the exact interfaces from docs/CONTRACTS.md.
3. Create src/config.ts to load and strictly validate epochshift.config.json (fail fast with clear errors, no silent defaults for required fields).
4. Create src/lock.ts (single-controller lockfile with live-PID check and stale dead-PID takeover).
5. Create src/logger.ts (append-only ISO-8601 JSONL logger writing to runs/<shift-id>/events.jsonl; redact secret-like values).
6. Create src/checkpoint.ts (atomic write: temp file -> fsync -> rename to runs/<shift-id>/checkpoint.json).
7. Add offline unit tests in test/foundation.test.ts using Node's built-in node:test + node:assert.
Keep functions small and SonarQube-clean (no empty catches, no shell strings, strict types). Run npm run typecheck and node --test.
```

---

## Prompt 2 — Frozen ML Target Baseline (`target/`)
```text
Read docs/PRD.md, docs/CONTRACTS.md, and docs/VERIFICATION.md.
Create the self-contained tabular ML target under target/ using Python libraries already installed (numpy, pandas, scikit-learn, lightgbm, xgboost):
1. target/requirements.txt listing pinned versions used.
2. target/prepare_split.py (FROZEN): loads a real public tabular dataset (e.g. a compact scikit-learn/OpenML or reproducible local CSV fetcher) and writes deterministic 5-fold StratifiedKFold indices plus a SHA-256 split_hash. Must use explicit UTF-8 encoding and with-context managers.
3. target/evaluate.py (FROZEN): helper functions that compute cvScore, trainScore, foldScores, assert finite values, and verify split_hash matches the frozen split.
4. target/train.py (EDITABLE BY TIRION): simple baseline (e.g. LogisticRegression or shallow RandomForest) accepting --out <artifactDir> --seed <seed>, writing <artifactDir>/metrics.json matching MetricPayload schemaVersion 1 in docs/CONTRACTS.md.
5. Add a Python sanity test in test/test_target.py verifying deterministic split_hash and valid metrics.json.
Keep Python SonarQube-clean: type hints, encoding="utf-8", no bare except:, fixed random_state, low complexity. Run target/prepare_split.py and target/train.py to verify.
```

---

## Prompt 3 — `RunnerAdapter`, `LocalRunner`, and `KaggleRunner`
```text
Read docs/ARCHITECTURE.md and docs/CONTRACTS.md (section 4 & 8.2).
Implement the pluggable runner layer using child_process.execFile / spawn with shell: false only:
1. src/runners/adapter.ts defining RunnerAdapter, RunHandle, and RunStatusSnapshot.
2. src/runners/local-runner.ts: spawns python3 target/train.py --out <artifactDir> --seed <seed> inside the worktree, redirects output to train.log, returns RunHandle with pid immediately. Implement poll(), reattach() (checks live PID without respawning), fetchArtifacts(), and cancel().
3. src/runners/kaggle-runner.ts: stages target files + clean kernel-metadata.json (no secrets, is_private: true), pushes via `kaggle kernels push -p <stageDir>`, polls via `kaggle kernels status <ref>`, fetches via `kaggle kernels output <ref> -p <artifactDir>`. Implement reattach() so restarting skips push and resumes polling the saved kernelRef.
4. Add unit tests in test/runners.test.ts with mocked command executors testing submit, poll, reattach (no duplicate submit!), error, and timeout paths.
Run npm run typecheck and node --test.
```

---

## Prompt 4 — Worktree Isolation, Deterministic Verifier, GitHub Draft PR & SonarQube Gate
```text
Read docs/VERIFICATION.md and docs/CONTRACTS.md.
Implement the safety and verification gates (pure deterministic TypeScript, zero LLM calls):
1. src/worktree.ts: creates isolated git worktree + branch exp/<runId>, computes git diff --name-only against base SHA, commits allowed changes, cleans up safely. Never touches main.
2. src/gates/verifier.ts: implements checks V1-V6 from docs/VERIFICATION.md (allowlist + frozen paths, py_compile + secret-regex scan, metrics.json schema, finite values + fold count, splitHash/metricName/seed match, minDelta improvement for maximize/minimize, overfitGap diagnostic).
3. src/gates/github-pr.ts: pushes exp/<runId> and creates/updates a DRAFT PR via `gh pr create --draft` (never merges!).
4. src/gates/sonarqube.ts: polls SonarQube Cloud API for pullRequest=<prNum> / branch=<branch>, requires exact revision === commitSha, reads qualitygates/project_status and open issues for retry feedback. Must FAIL CLOSED on ERROR, PENDING timeout, wrong revision, or unreachable network.
5. Add unit tests in test/gates.test.ts covering every failure path (V1-V6, NaN, Infinity, splitHash mismatch, secret regex, SonarQube wrong revision / unreachable / ERROR).
Run npm run typecheck and node --test.
```

---

## Prompt 5 — Omega Crew (`Analyst`, `Engineer` via `tirion --prompt`, `Morning Editor`) & Durable Workflow
```text
Load the omega-core skill first and read docs/ARCHITECTURE.md, docs/CONTRACTS.md, and docs/VERIFICATION.md.
Remember: ONLY import @future-agi/omega-core, @future-agi/omega-sdk, @future-agi/omega-memory (NEVER @omega/*).
Build the 4-role crew and crash-safe orchestration:
1. src/crew/analyst.ts: Omega agent reading past RunReceipt summaries + Omega memory, proposing one schema-validated single-variable ExperimentHypothesis (with SHA-256 fingerprint dedup check).
2. src/crew/engineer.ts: supervised headless Tirion wrapper invoking `tirion -C <worktreeDir> -p <prompt> --access workspace --format json` (shell: false, bounded timeout), passing allowed/frozen paths and optional retry #1 failure feedback.
3. src/crew/morning-editor.ts: Omega agent writing ONLY the concise narrative brief and next-night queue from pre-computed report stats (cannot alter numeric values).
4. src/crew/workflow.ts: durable step-by-step workflow saving checkpoint.json atomically after every step (PLANNED -> HYPOTHESIS_READY -> CODE_EDITED -> SCOPE_CHECKED -> RUNNING -> ARTIFACTS_FETCHED -> VERIFIED -> PR_OPENED -> SONAR_CHECKED -> RECEIPT_WRITTEN), max 1 revision per failed run, re-attaching active runner handles on resume without repeating Tirion or submit().
5. Support an offline/recorded mode for fast tests with zero API keys.
Run npm run typecheck and node --test.
```

---

## Prompt 6 — Morning Report Renderer (Inline SVG Graphs) & CLI Entry
```text
Read docs/MORNING_REPORT.md and docs/RUNBOOK.md.
1. src/report/charts.ts: pure TypeScript inline SVG chart generators (zero external CDNs/libs):
   - CV Score Progression curve (baseline dashed line + color-coded status markers + SVG <title> tooltips)
   - Train vs. Validation Gap (overfitting monitor)
   - Shift timeline & status breakdown bar
   Must gracefully handle 0 runs, 1 run, all-failed runs, and mixed outcomes.
2. src/report/render.ts: builds self-contained dark-mode runs/<shift-id>/report.html and report.md from receipts/*.json + events.jsonl + Morning Editor narrative. Includes KPI cards, "Needs You Today" box, Leaderboard table, and mandatory "What Went Wrong" section.
3. src/cli.ts: clean CLI supporting `start`, `resume`, `status`, and `report`, plus npm scripts (shift:start, shift:resume, shift:status, shift:report, test) in package.json.
4. Create epochshift.config.json configured for LocalRunner first (with commented/documented KaggleRunner block) and update .gitignore to ignore runs/**/shift.lock while keeping receipts/logs/reports trackable.
5. Add unit tests in test/report.test.ts. Run npm run typecheck, node --test, and npm run validate.
```

---

## Prompt 7 — Rehearsal, Pull-the-Plug Drill & README Polish
```text
Run a full verification pass:
1. Check `npm run typecheck`, `npm test`, and `npm run validate` all pass.
2. Run a 2-iteration rehearsal using LocalRunner and inspect generated events.jsonl, receipts/, report.html, and report.md.
3. Verify the pull-the-plug drill (kill -9 mid-RUNNING -> resume) produces lock_recovered and zero duplicate Tirion/runner calls; document the proof in runs/drill-<date>/NOTE.md.
4. Check SonarQube Cloud issues using the connected SonarQube MCP server and fix any bugs, smells, or hotspots so the Quality Gate passes on main.
5. Update README.md with: project pitch, architecture diagram, setup & run commands, pull-the-plug proof, Morning Report screenshot/link, MIT license mention, and disclosure of any secondary AI tools used (Antigravity used for pre-build planning/docs; Tirion used as primary coding tool).
```
