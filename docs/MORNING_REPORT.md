# EpochShift — Morning Report Specification

> Designed for both daily ML/Kaggle usefulness **and** the Night Shift **Best Morning Report** bonus (AirPods 5 for every team member).

**Judging cue from WeMakeDevs:** *"Clear, useful, honest about what went wrong, and fun to read."*

---

## 1. Output Files

Generated automatically at the end of every shift (and on-demand via `npm run shift:report -- --shift <shift-id>`):

* **`runs/<shift-id>/report.html`** — self-contained dark-mode HTML dashboard (inline CSS + inline SVG charts; **zero** external CDN/JS dependencies so it opens offline straight from the repo!).
* **`runs/<shift-id>/report.md`** — concise Markdown summary suitable for GitHub PR comments, Slack/Discord, or README preview.

---

## 2. Required Sections (in Order)

1. **Good Morning Header (3-Second Glance)**
   * Shift ID, window (`startedAt` → `finishedAt`, total wall-clock hours, runner used: `LocalRunner` / `KaggleRunner`).
   * 4 KPI cards:
     * **Best CV Score** (`baseline → best`, `+delta`)
     * **Runs Completed** (`X ready` / `Y discarded` / `Z blocked`)
     * **SonarQube Gate** (`main` status + candidate PR gates passed/blocked)
     * **Crash Recoveries** (e.g., `1 recovery at 03:12 AM — 0 duplicate runs`)
2. **"Needs You Today" Action Box (Solves the 4 AM → 2 PM Problem)**
   * Ranked max-3 bullet list with exact links/commands:
     1. *Approve & merge draft PR `#N` (`+0.014 CV`, SonarQube ✅)*
     2. *Inspect blocked run `#M` (why it failed, exact file/line)*
     3. *Suggested next manual experiment for tonight*
3. **Graphs (Generated Deterministically in Pure TS → Inline SVG)**
   * **Chart 1 — CV Score Progression:** line + scatter plot across `run-000..run-N`, dashed baseline line, color-coded markers (`green = READY_FOR_REVIEW`, `gray = DISCARDED_NO_GAIN`, `red = BLOCKED_*`), hovering tooltips via SVG `<title>`.
   * **Chart 2 — Train vs. Validation Gap (Overfitting Monitor):** grouped/paired bars or dual lines per valid run showing `trainScore` vs `cvScore` so you spot overfitting instantly.
   * **Chart 3 — Shift Timeline / Status Breakdown:** horizontal timeline bar showing duration of each step/iteration, sleeps, and any crash/resume gap.
4. **Experiment Leaderboard Table**
   * Columns: `Run ID` · `Model / Hypothesis` · `Runner` · `CV Score` · `Δ vs Best` · `Overfit Gap` · `Duration` · `SonarQube` · `Status` · `PR / Receipt`
   * Sorted with `READY_FOR_REVIEW` best score highlighted; every row links to its exact receipt JSON & draft PR (if opened).
5. **What Went Wrong (Mandatory Honesty Section!)**
   * Explicitly lists **every** discarded, blocked, timed-out, crashed, or SonarQube-rejected run — never hides failures!
   * Plain-English reason per failure (e.g., *"Run #4 overfit badly: train 0.99 vs CV 0.81"*, *"Run #6 blocked: SonarQube flagged broad `except Exception` at `target/train.py:88`"*, *"Run #7 rejected: Tirion touched frozen `target/evaluate.py`"*).
   * If zero failures occurred, explicitly state `"0 failures recorded — verify logs for completeness."`
6. **Crash Recovery & Audit Integrity**
   * Total events in `events.jsonl`, `split_hash` verified across all valid runs, lock takeovers, confirmation of zero duplicate Tirion calls per `runId`.
7. **Next Night's Queue (Analyst Recommendations)**
   * 2–3 concrete, untested hypotheses based on what moved CV most tonight.

---

## 3. Anti-Hallucination Rules

* **Charts, tables, KPIs, and counts** are computed 100% by TypeScript code directly from `receipts/*.json` and `events.jsonl`.
* The **Morning Editor** Omega agent only writes the **3-paragraph narrative brief** and **next-night suggestions** from the computed JSON summary — and is forbidden from modifying numeric fields.
* If a receipt is missing or corrupt, the renderer displays an explicit `"MISSING/CORRUPT RECEIPT"` warning row instead of skipping it silently.
