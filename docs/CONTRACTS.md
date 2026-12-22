# EpochShift — Data Contracts & CLI Interfaces

All modules communicate through explicit, validated JSON/TypeScript contracts so Tirion, Omega, the runners, and the deterministic verifier stay strictly decoupled.

---

## 1. Shift Configuration (`epochshift.config.json`)

```ts
export type MetricDirection = "maximize" | "minimize";
export type RunnerKind = "local" | "kaggle";

export interface EpochShiftConfig {
  shiftId: string;                     // e.g. "night-20261221"
  projectName: string;                 // e.g. "EpochShift"
  runner: RunnerKind;                  // "local" | "kaggle"
  metricName: string;                  // e.g. "roc_auc" | "rmse" | "f1_macro"
  metricDirection: MetricDirection;
  minDelta: number;                    // minimum improvement to promote (>= 0)
  seed: number;                        // fixed base seed, e.g. 42
  maxIterations: number;               // hard cap, e.g. 20
  maxDurationHours: number;            // e.g. 7.0 (>= 6.0 for hackathon run)
  slotIntervalMinutes: number;         // optional pacing between iterations
  maxRevisionsPerRun: number;          // default 1 (never unbounded)
  allowedEditPaths: string[];          // e.g. ["target/train.py"]
  frozenPaths: string[];               // e.g. ["target/prepare_split.py", "target/evaluate.py"]
  wandb?: { enabled: boolean; project: string; entity?: string };  // optional experiment tracking
  sonarqube: {
    hostUrl: string;                   // "https://sonarcloud.io"
    projectKey: string;                // "MohitBareja16_epoch-shift"
    branchBase: string;                // "main"
    pollTimeoutSeconds: number;        // e.g. 300
    pollIntervalSeconds: number;       // e.g. 15
  };
  github: {
    repo: string;                      // "MohitBareja16/epoch-shift"
    baseBranch: string;                // "main"
    openDraftPrs: boolean;             // true (never auto-merge!)
  };
  local?: {
    pythonBin: string;                 // default "python3"
    trainScript: string;               // "target/train.py"
    runTimeoutSeconds: number;         // e.g. 900
  };
  kaggle?: {
    username: string;                  // e.g. "mohitbareja16"
    kernelSlug: string;                // e.g. "epochshift-novartis-runner"
    datasetSources: string[];          // e.g. []
    competitionSources: string[];      // e.g. ["novartis-breastcancer"]
    isPrivate: boolean;                // default true
    enableGpu: boolean;                // true if model uses GPU, false for fast CPU GBDT/Cox
    enableInternet: boolean;           // default false (competition data mounted offline!)
    pollTimeoutSeconds: number;        // e.g. 1800
    pollIntervalSeconds: number;       // e.g. 30
  };
  models: {
    analyst: string;                   // Omega vendor:model string
    morningEditor: string;             // Omega vendor:model string
    tirionAccess: "workspace" | "auto";
  };
}
```

---

## 2. Training Script Output (`metrics.json`)

`train.py` writes `<artifactDir>/candidate/metrics.json` and `candidate/oof.csv` (`USUBJID`, `risk`). The frozen `score.py` checks them and writes the authoritative `<artifactDir>/metrics.json`:

```ts
export interface MetricPayload {
  schemaVersion: 1;
  runId: string;                       // e.g. "run-003"
  splitHash: string;                   // SHA-256 hex emitted by frozen prepare_split.py
  seed: number;                        // exact seed used
  metricName: string;                  // must match config.metricName
  cvScore: number;                     // finite float (no NaN / Infinity)
  trainScore: number;                  // finite float (for overfitting gap tracking)
  foldScores: number[];                // per-fold finite floats
  durationSeconds: number;             // wall-clock training duration
  modelFamily: string;                 // e.g. "LightGBM" | "XGBoost" | "LogisticRegression"
  featureCount: number;                // integer >= 1
  notes?: string;                      // optional non-authoritative diagnostics
  scoredBy?: string;                   // "target/score.py"
}
```

---

## 3. Analyst Output (`ExperimentHypothesis`)

```ts
export interface ExperimentHypothesis {
  id: string;                          // e.g. "hyp-003"
  title: string;                       // concise single-variable title
  category:
    | "feature_engineering"
    | "hyperparameter"
    | "regularization"
    | "model_family"
    | "preprocessing"
    | "ensembling";
  rationale: string;                   // grounded in prior receipt metrics
  expectedDirection: "increase" | "decrease";
  plannedChange: string;               // exact edit instruction for Tirion
  targetFiles: string[];               // subset of config.allowedEditPaths
  fingerprint: string;                 // SHA-256 of normalized (category + plannedChange)
  basedOnRuns?: string[];              // earlier runs whose results led to this idea
}
```

---

## 4. Runner Interface (`RunnerAdapter`)

```ts
export type RunnerState =
  | "submitted"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "unknown";

export interface RunHandle {
  runner: "local" | "kaggle";
  runId: string;
  submittedAt: string;                 // ISO-8601 UTC
  artifactDir: string;
  pid?: number;                        // LocalRunner
  kernelRef?: string;                  // KaggleRunner ("<user>/<slug>")
  kernelVersion?: number;              // KaggleRunner
}

export interface RunStatusSnapshot {
  state: RunnerState;
  exitCode?: number;
  message?: string;
  checkedAt: string;                   // ISO-8601 UTC
}

export interface RunnerAdapter {
  readonly kind: "local" | "kaggle";
  submit(ctx: {
    runId: string;
    worktreeDir: string;
    artifactDir: string;
    seed: number;
  }): Promise<RunHandle>;
  poll(handle: RunHandle): Promise<RunStatusSnapshot>;
  reattach(handle: RunHandle): Promise<RunStatusSnapshot>;
  fetchArtifacts(handle: RunHandle): Promise<{ metricsPath: string; logPath: string }>;
  cancel(handle: RunHandle): Promise<void>;
}
```

---

## 5. Run Verdict, Receipt & Checkpoint

```ts
export type RunOutcome =
  | "BASELINE"
  | "READY_FOR_REVIEW"                 // beat best_score AND SonarQube OK
  | "DISCARDED_NO_GAIN"                // valid run, did not beat best_score + minDelta
  | "BLOCKED_SCOPE"                    // edited outside allowedEditPaths or touched frozen file
  | "BLOCKED_INVALID_METRICS"          // missing/NaN/inf/split_hash mismatch
  | "BLOCKED_RUNNER"                   // training crashed or timed out
  | "BLOCKED_GATE"                     // SonarQube red / error / unreachable
  | "BLOCKED_TIRION";                  // Tirion exited non-zero or made no diff

export interface GateResult {
  status: "OK" | "ERROR" | "PENDING" | "UNREACHABLE" | "SKIPPED";
  commitSha: string;
  dashboardUrl?: string;
  failedConditions?: string[];
  checkedAt: string;
}

export interface RunReceipt {
  schemaVersion: 1;
  shiftId: string;
  runId: string;
  attempt: number;                     // 0 = initial, 1 = revision
  outcome: RunOutcome;
  hypothesis: ExperimentHypothesis | null; // null for baseline run-000
  branch: string;                      // e.g. "exp/run-003"
  commitSha: string | null;
  changedFiles: string[];
  runnerHandle: RunHandle | null;
  metrics: MetricPayload | null;
  baselineScore: number;
  previousBestScore: number;
  deltaFromBest: number | null;
  overfitGap: number | null;           // trainScore - cvScore (adjusted by direction)
  verifierErrors: string[];
  sonarGate: GateResult | null;
  draftPrUrl: string | null;
  startedAt: string;
  finishedAt: string;
  durationSeconds: number;
  honestNote: string;                  // plain-English reason for outcome
}
```

---

## 6. Durable Checkpoint (`runs/<shift-id>/checkpoint.json`)

```ts
export type StepName =
  | "PLANNED"
  | "HYPOTHESIS_READY"
  | "CODE_EDITED"
  | "SCOPE_CHECKED"
  | "RUNNING"
  | "ARTIFACTS_FETCHED"
  | "VERIFIED"
  | "PR_OPENED"
  | "SONAR_CHECKED"
  | "RECEIPT_WRITTEN";

export interface ShiftCheckpoint {
  schemaVersion: 1;
  shiftId: string;
  startedAt: string;
  updatedAt: string;
  baseline: {
    score: number;
    splitHash: string;
    seed: number;
    commitSha: string;
  } | null;
  bestScore: number | null;
  bestRunId: string | null;
  completedRunIds: string[];
  seenHypothesisFingerprints: string[];
  activeRun: {
    runId: string;
    attempt: number;
    step: StepName;
    branch: string;
    worktreeDir: string;
    commitSha: string | null;
    hypothesis: ExperimentHypothesis | null;
    runnerHandle: RunHandle | null;
    draftPrUrl: string | null;
    lastFailureFeedback: string | null;
  } | null;
}
```

---

## 7. Append-Only Audit Log (`runs/<shift-id>/events.jsonl`)

Each line is one valid JSON object (never multi-line):

```json
{"ts":"2026-12-21T02:14:09.120Z","shiftId":"night-20261221","runId":"run-003","role":"engineer","event":"tirion_completed","step":"CODE_EDITED","detail":{"branch":"exp/run-003","changedFiles":["target/train.py"],"durationMs":41200}}
```

Required fields: `ts` (ISO-8601 UTC), `shiftId`, `runId` (or `"system"`), `role` (`"system" | "analyst" | "engineer" | "runner" | "gatekeeper" | "editor"`), `event`, `step`, `detail` (object — **never** include secrets/tokens).

---

## 8. External CLI Command Contracts

### 8.1 Headless Tirion (`Engineer`)
```text
tirion -C <worktreeDir> -p <structuredPrompt> --access <workspace|auto> --format json
```
* Invoked via `execFile("tirion", args, { shell: false, timeout, cwd: worktreeDir })`.
* Prompt explicitly lists: allowed edit files, frozen files, single hypothesis, and (on retry #1) exact failure feedback from Verifier/SonarQube.
* Verify `tirion` exit code + `git diff --name-only` after completion.

### 8.2 Kaggle CLI (`KaggleRunner`)
* Submit: `kaggle kernels push -p <stageDir>`
* Poll: `kaggle kernels status <username>/<kernelSlug>-<runId>-a<attempt>-<shiftHash>`
* Fetch: `kaggle kernels output <username>/<kernelSlug>-<runId>-a<attempt>-<shiftHash> -p <artifactDir>`
* Auth: reads existing `~/.kaggle/` credentials or `KAGGLE_USERNAME`/`KAGGLE_KEY` from environment. **Never** copy credentials into repo, staging dirs, or logs.

### 8.3 SonarQube Cloud API (`Gatekeeper`)
* Quality Gate check (public project works unauthenticated; private uses `SONAR_TOKEN` env var if set):
  * `GET https://sonarcloud.io/api/project_analyses/search?project=<projectKey>&branch=<branch>` (match exact `revision === commitSha`!)
  * `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=<projectKey>&branch=<branch>`
  * `GET https://sonarcloud.io/api/issues/search?componentKeys=<projectKey>&branch=<branch>&resolved=false&ps=20` (for actionable feedback on retry #1!)

### 8.4 GitHub Draft PR (`Gatekeeper`)
* `gh pr create --draft --base main --head exp/<runId> --title "..." --body-file <tmpBodyFile>`
* Never invokes `gh pr merge`.
