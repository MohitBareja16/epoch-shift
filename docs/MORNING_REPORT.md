# EpochShift — Morning Report Specification

> Designed for both daily ML/Kaggle usefulness **and** the Night Shift **Best Morning Report** bonus (AirPods 5 for every team member).

**Judging cue from WeMakeDevs:** *"Clear, useful, honest about what went wrong, and fun to read."*

---

## 1. Output Files

Generated automatically at the end of every shift (and on-demand via `npm run shift:report -- --shift <shift-id>`):

* **`runs/<shift-id>/report.html`** — self-contained HTML report (inline CSS, SVG charts and one small inline script; **zero** external dependencies so it opens offline straight from the repo!).
* **`runs/<shift-id>/report.md`** — concise Markdown summary suitable for GitHub PR comments, Slack/Discord, or README preview.

---

## 2. Sections (in Order)

The page answers three questions first: did the model improve, what do I need to do, and what went wrong. `report.md` follows the same order with the same facts.

1. **Night sky hero:** a full-width band whose horizontal axis is the real shift time, from deep blue to a warm dawn. It holds the headline, the tally, four figures (best CV score with change and 95% interval, accepted of total, SonarQube passed and stopped, hours unattended with crashes recovered) and the best-so-far staircase with every run at its finish time, the baseline, and each controller stop with its times. It uses the same night colours in both themes; text contrast ratios are recorded in `src/report/hero.ts`.
2. **Needs you today:** at most three actions as a checklist, with a button for the draft PR, beside the morning brief and the next night's queue. Ticks are remembered in the browser's `localStorage` under the shift id.
3. **What went wrong:** one entry per kind of failure (blocked outcomes, no gain, controller stops, unreadable receipts, damaged log lines): what happened, what the system did, and the time it cost. With no failures it says what was checked.
4. **How the night learned:** a tree built only from the recorded `hypothesis.basedOnRuns` links. A run with several sources is drawn under the first earlier one and names the others. Hidden when no run cites anything but the baseline.
5. **Training results:** gain from each accepted change, train and validation score with the overfit gap, fold-score box plots, and a run schedule (Gantt) showing controller downtime.
6. **Model evaluation:** best model against the baseline: ROC, precision-recall, calibration, Kaplan-Meier survival by predicted risk, risk distribution, confusion matrix, learning curve, and permutation feature importance.
7. **Experiment leaderboard:** every run, including failures, one line of title and one of reason, with filters. A row opens to the planned change, rationale, per-fold change against the best run at the time, SonarQube findings and links. Unreadable receipts are shown as `MISSING/CORRUPT RECEIPT`.
8. **Crash recovery and audit integrity:** a table of check, result and evidence, each marked pass or problem.

The evaluation curves come from `artifacts/<run>/diagnostics.json`. The frozen scorer computes them from the verified out-of-fold predictions, binned so no patient-level value is stored. They are drawn only when the file's score and split match the receipt. The learning curve and feature importance are recorded by the trainer through the frozen `target/explain.py`.

The page loads nothing from elsewhere: one small inline script handles tooltips, the theme switch, the checklist and opening a linked run. It follows light and dark mode, works on a phone, stays readable with JavaScript off and prints on white. `npm run report:demo` renders it from invented, clearly labelled data outside `runs/`.

---

## 3. Anti-Hallucination Rules

* **Charts, tables, KPIs, and counts** are computed 100% by TypeScript code directly from `receipts/*.json`, `events.jsonl`, and `diagnostics.json`.
* The **Morning Editor** Omega agent only writes the **narrative brief** and **next-night suggestions** from the computed JSON summary — and is forbidden from modifying numeric fields.
* If a receipt is missing or corrupt, the renderer displays an explicit `"MISSING/CORRUPT RECEIPT"` warning row instead of skipping it silently.
