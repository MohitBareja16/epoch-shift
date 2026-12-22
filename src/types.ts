export type MetricDirection = "maximize" | "minimize";
export type RunnerKind = "local" | "kaggle";

export interface EpochShiftConfig {
  shiftId: string;
  projectName: string;
  runner: RunnerKind;
  metricName: string;
  metricDirection: MetricDirection;
  minDelta: number;
  seed: number;
  maxIterations: number;
  maxDurationHours: number;
  slotIntervalMinutes: number;
  maxRevisionsPerRun: number;
  allowedEditPaths: string[];
  frozenPaths: string[];
  sonarqube: {
    hostUrl: string;
    projectKey: string;
    branchBase: string;
    pollTimeoutSeconds: number;
    pollIntervalSeconds: number;
  };
  github: {
    repo: string;
    baseBranch: string;
    openDraftPrs: boolean;
  };
  local?: {
    pythonBin: string;
    trainScript: string;
    runTimeoutSeconds: number;
  };
  kaggle?: {
    username: string;
    kernelSlug: string;
    datasetSources: string[];
    competitionSources: string[];
    isPrivate: boolean;
    enableGpu: boolean;
    enableInternet: boolean;
    pollTimeoutSeconds: number;
    pollIntervalSeconds: number;
  };
  /** Optional experiment tracking in Weights & Biases. */
  wandb?: {
    enabled: boolean;
    project: string;
    entity?: string;
  };
  models: {
    analyst: string;
    morningEditor: string;
    tirionAccess: "workspace" | "auto";
  };
}

export interface MetricPayload {
  schemaVersion: 1;
  runId: string;
  splitHash: string;
  seed: number;
  metricName: string;
  cvScore: number;
  trainScore: number;
  foldScores: number[];
  durationSeconds: number;
  modelFamily: string;
  featureCount: number;
  notes?: string;
  scoredBy?: string;
}

export interface ExperimentHypothesis {
  id: string;
  title: string;
  category: "feature_engineering" | "hyperparameter" | "regularization" | "model_family" | "preprocessing" | "ensembling";
  rationale: string;
  expectedDirection: "increase" | "decrease";
  plannedChange: string;
  targetFiles: string[];
  fingerprint: string;
  /** Earlier runs whose results led to this idea, as named by the Analyst. */
  basedOnRuns?: string[];
}

export type RunnerState = "submitted" | "running" | "completed" | "failed" | "cancelled" | "timed_out" | "unknown";

export interface RunHandle {
  runner: "local" | "kaggle";
  runId: string;
  submittedAt: string;
  artifactDir: string;
  pid?: number;
  kernelRef?: string;
  kernelVersion?: number;
}

export interface RunStatusSnapshot {
  state: RunnerState;
  exitCode?: number;
  message?: string;
  checkedAt: string;
}

export interface RunnerAdapter {
  readonly kind: "local" | "kaggle";
  submit(ctx: { shiftId: string; runId: string; attempt: number; worktreeDir: string; artifactDir: string; seed: number }): Promise<RunHandle>;
  poll(handle: RunHandle): Promise<RunStatusSnapshot>;
  reattach(handle: RunHandle): Promise<RunStatusSnapshot>;
  fetchArtifacts(handle: RunHandle): Promise<{ metricsPath: string; logPath: string }>;
  cancel(handle: RunHandle): Promise<void>;
}

export type RunOutcome = "BASELINE" | "READY_FOR_REVIEW" | "DISCARDED_NO_GAIN" | "BLOCKED_SCOPE" | "BLOCKED_INVALID_METRICS" | "BLOCKED_RUNNER" | "BLOCKED_GATE" | "BLOCKED_TIRION";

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
  attempt: number;
  outcome: RunOutcome;
  hypothesis: ExperimentHypothesis | null;
  branch: string;
  commitSha: string | null;
  changedFiles: string[];
  runnerHandle: RunHandle | null;
  metrics: MetricPayload | null;
  baselineScore: number;
  previousBestScore: number;
  deltaFromBest: number | null;
  overfitGap: number | null;
  verifierErrors: string[];
  sonarGate: GateResult | null;
  draftPrUrl: string | null;
  startedAt: string;
  finishedAt: string;
  durationSeconds: number;
  honestNote: string;
  /** Run whose commit this candidate was built on (absent in older receipts). */
  baseRunId?: string;
}

export type StepName = "PLANNED" | "HYPOTHESIS_READY" | "CODE_EDITED" | "SCOPE_CHECKED" | "RUNNING" | "ARTIFACTS_FETCHED" | "VERIFIED" | "PR_OPENED" | "SONAR_CHECKED" | "RECEIPT_WRITTEN";

export interface ShiftCheckpoint {
  schemaVersion: 1;
  shiftId: string;
  startedAt: string;
  updatedAt: string;
  baseline: { score: number; splitHash: string; seed: number; commitSha: string } | null;
  bestScore: number | null;
  bestRunId: string | null;
  bestCommitSha?: string | null;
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
    baseSha?: string;
    baseRunId?: string;
  } | null;
}

export type EventRole = "system" | "analyst" | "engineer" | "runner" | "gatekeeper" | "editor";
export interface AuditEvent {
  ts: string;
  shiftId: string;
  runId: string;
  role: EventRole;
  event: string;
  step: StepName;
  detail: Record<string, unknown>;
}
