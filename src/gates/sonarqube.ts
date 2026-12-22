import type { GateResult } from "../types.ts";

export interface SonarGateOptions {
  hostUrl: string;
  projectKey: string;
  branch?: string;
  pullRequest?: string;
  commitSha: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  fetcher?: typeof fetch;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  token?: string;
}

export interface SonarGateCheck {
  result: GateResult;
  retryFeedback: string[];
}

interface AnalysisSearchResponse {
  analyses?: Array<{ revision?: string }>;
}

interface PullRequestsListResponse {
  pullRequests?: Array<{ key?: string; commit?: { sha?: string }; status?: { qualityGateStatus?: string } }>;
}

interface QualityGateResponse {
  projectStatus?: { status?: string; conditions?: Array<{ metricKey?: string; status?: string; actualValue?: string }> };
}

interface IssueSearchResponse {
  issues?: Array<{ message?: string; component?: string; line?: number; rule?: string }>;
}

const MAX_CONSECUTIVE_ERRORS = 5;
const REQUEST_TIMEOUT_MS = 30_000;

export class SonarQubeGate {
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  private readonly options: SonarGateOptions;

  constructor(options: SonarGateOptions) {
    this.options = options;
    if (Boolean(options.branch) === Boolean(options.pullRequest)) throw new Error("Specify exactly one SonarQube branch or pullRequest context");
    this.fetcher = options.fetcher ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  async check(): Promise<SonarGateCheck> {
    const started = this.now();
    const deadline = started + (this.options.timeoutMs ?? 300_000);
    const issueFeedback: string[] = [];
    let consecutiveErrors = 0;
    while (this.now() <= deadline) {
      try {
        const exact = await this.hasExactAnalysis();
        consecutiveErrors = 0;
        if (!exact) {
          if (this.now() >= deadline) return { result: this.gate("PENDING", ["Timed out waiting for analysis of the exact commit revision"]), retryFeedback: issueFeedback };
          await this.sleep(Math.min(this.options.pollIntervalMs ?? 15_000, deadline - this.now()));
          continue;
        }
        const quality = await this.request<QualityGateResponse>("qualitygates/project_status");
        const gateStatus = quality.projectStatus?.status;
        if (gateStatus === "OK") {
          const issueResponse = await this.request<IssueSearchResponse>("issues/search", true);
          for (const issue of issueResponse.issues ?? []) {
            issueFeedback.push([issue.component, issue.line, issue.rule, issue.message].filter((value) => value !== undefined).join(":"));
          }
          return { result: this.gate("OK"), retryFeedback: issueFeedback };
        }
        if (gateStatus === "ERROR") {
          const failedConditions = (quality.projectStatus?.conditions ?? [])
            .filter((condition) => condition.status === "ERROR")
            .map((condition) => `Failed condition ${condition.metricKey ?? "unknown"}: actual ${condition.actualValue ?? "n/a"}`);
          const issueResponse = await this.request<IssueSearchResponse>("issues/search", true);
          for (const issue of issueResponse.issues ?? []) issueFeedback.push([issue.component, issue.line, issue.rule, issue.message].filter((value) => value !== undefined).join(":"));
          return { result: this.gate("ERROR", ["SonarQube quality gate is ERROR", ...failedConditions, ...issueFeedback]), retryFeedback: issueFeedback };
        }
        if (gateStatus !== "PENDING") return { result: this.gate("UNREACHABLE", [`Unknown SonarQube status: ${String(gateStatus)}`]), retryFeedback: issueFeedback };
        if (this.now() >= deadline) return { result: this.gate("PENDING", ["SonarQube quality gate timed out while pending"]), retryFeedback: issueFeedback };
        await this.sleep(Math.min(this.options.pollIntervalMs ?? 15_000, deadline - this.now()));
      } catch (error) {
        consecutiveErrors += 1;
        issueFeedback.length = 0;
        if (consecutiveErrors < MAX_CONSECUTIVE_ERRORS && this.now() < deadline) {
          await this.sleep(Math.min(this.options.pollIntervalMs ?? 15_000, deadline - this.now()));
          continue;
        }
        return { result: this.gate("UNREACHABLE", [error instanceof Error ? error.message : String(error)]), retryFeedback: issueFeedback };
      }
    }
    return { result: this.gate("PENDING", ["SonarQube quality gate timed out while pending"]), retryFeedback: issueFeedback };
  }

  private gate(status: GateResult["status"], details: string[] = []): GateResult {
    const dashboardUrl = new URL("/dashboard", this.options.hostUrl);
    dashboardUrl.searchParams.set("id", this.options.projectKey);
    if (this.options.pullRequest) dashboardUrl.searchParams.set("pullRequest", this.options.pullRequest);
    if (this.options.branch) dashboardUrl.searchParams.set("branch", this.options.branch);
    return { status, commitSha: this.options.commitSha, failedConditions: details, checkedAt: new Date(this.now()).toISOString(), dashboardUrl: dashboardUrl.toString() };
  }

  private async hasExactAnalysis(): Promise<boolean> {
    if (this.options.pullRequest) {
      const response = await this.request<PullRequestsListResponse>("project_pull_requests/list");
      return Boolean(response.pullRequests?.find((item) => item.key === this.options.pullRequest && item.commit?.sha === this.options.commitSha));
    }
    const analysis = await this.request<AnalysisSearchResponse>("project_analyses/search");
    return Boolean(analysis.analyses?.find((item) => item.revision === this.options.commitSha));
  }

  private async request<T>(endpoint: string, includeIssues = false): Promise<T> {
    const url = new URL(`/api/${endpoint}`, this.options.hostUrl);
    if (endpoint === "qualitygates/project_status") url.searchParams.set("projectKey", this.options.projectKey);
    else if (endpoint === "issues/search") url.searchParams.set("componentKeys", this.options.projectKey);
    else url.searchParams.set("project", this.options.projectKey);
    if (this.options.pullRequest && endpoint !== "project_pull_requests/list") url.searchParams.set("pullRequest", this.options.pullRequest);
    if (this.options.branch) url.searchParams.set("branch", this.options.branch);
    if (includeIssues) {
      url.searchParams.set("resolved", "false");
      url.searchParams.set("ps", "20");
    }
    const headers: HeadersInit = this.options.token ? { Authorization: `Bearer ${this.options.token}` } : {};
    const response = await this.fetcher(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`SonarQube ${endpoint} returned HTTP ${response.status}`);
    return response.json() as Promise<T>;
  }
}
