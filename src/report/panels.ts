import { NEAR_END, type Diagnostics } from "./diagnostics.ts";
import { autoAxis, empty, escapeHtml, frame, hoverStrips, key, line, niceTicks, stepLine, svg, unitAxis, type Frame } from "./plot.ts";

const WIDTH = 400;
const HEIGHT = 270;
const three = (value: number): string => value.toFixed(3);
const share = (value: number): string => `${Math.round(value * 100)}%`;

export interface Panel {
  title: string;
  note: string;
  body: string;
}

function diagonal(area: Frame): string {
  return `<line class="reference" stroke-dasharray="6 4" x1="${area.x(0)}" y1="${area.y(0)}" x2="${area.x(1)}" y2="${area.y(1)}"/>`;
}

function names(best: Diagnostics, baseline: Diagnostics | null, value: (entry: Diagnostics) => string): string {
  return key([{ name: "best", label: `${best.runId} (${value(best)})` }, ...(baseline ? [{ name: "base", label: `Baseline (${value(baseline)})` }] : [])]);
}

function rocPanel(best: Diagnostics, baseline: Diagnostics | null): Panel {
  const area = frame(WIDTH, HEIGHT, unitAxis("False positive rate"), unitAxis("True positive rate"));
  const old = baseline && baseline.roc.x.length === best.roc.x.length ? baseline : null;
  const hover = hoverStrips(area, best.roc.x, [{ label: best.runId, name: "best", ys: best.roc.y }, ...(old ? [{ label: "baseline", name: "base", ys: old.roc.y }] : [])], (x) => `False positive rate ${x.toFixed(2)}`, three);
  return { title: "ROC curve", note: "Dashed line: guessing at random.", body: `${names(best, old, (entry) => `AUC ${three(entry.roc.auc)}`)}${svg(area, "ROC curve", `${diagonal(area)}${old ? line(area, old.roc.x, old.roc.y, "base") : ""}${line(area, best.roc.x, best.roc.y, "best")}${hover}`)}` };
}

function precisionRecallPanel(best: Diagnostics, baseline: Diagnostics | null): Panel {
  const area = frame(WIDTH, HEIGHT, unitAxis("Recall"), unitAxis("Precision"));
  const old = baseline && baseline.pr.x.length === best.pr.x.length ? baseline : null;
  const chance = area.y(best.pr.prevalence);
  const hover = hoverStrips(area, best.pr.x, [{ label: best.runId, name: "best", ys: best.pr.y }, ...(old ? [{ label: "baseline", name: "base", ys: old.pr.y }] : [])], (x) => `Recall ${x.toFixed(2)}`, three);
  return { title: "Precision-recall curve", note: `Dashed line: flagging everyone (${share(best.pr.prevalence)} progressed).`, body: `${names(best, old, (entry) => `AP ${three(entry.pr.ap)}`)}${svg(area, "Precision-recall curve", `<line class="reference" stroke-dasharray="6 4" x1="${area.left}" x2="${area.right}" y1="${chance}" y2="${chance}"/>${old ? line(area, old.pr.x, old.pr.y, "base") : ""}${line(area, best.pr.x, best.pr.y, "best")}${hover}`)}` };
}

function calibrationPanel(best: Diagnostics, baseline: Diagnostics | null): Panel {
  if (!best.calibration) return { title: "Calibration", note: "", body: empty("This model outputs rankings, not probabilities") };
  const area = frame(WIDTH, HEIGHT, unitAxis("Predicted risk"), unitAxis("Observed rate"));
  const { predicted, observed } = best.calibration;
  const old = baseline?.calibration ? baseline : null;
  const dots = predicted.map((x, index) => `<g class="spot" data-tip="${escapeHtml(`${share(x)}  predicted\n${share(observed[index] ?? 0)}  observed`)}"><circle class="target" cx="${area.x(x)}" cy="${area.y(observed[index] ?? 0)}" r="13"/><circle class="dot best" cx="${area.x(x)}" cy="${area.y(observed[index] ?? 0)}" r="4.5"/></g>`).join("");
  return { title: "Calibration", note: "On the dashed line, predicted risk matches reality.", body: `${names(best, old, (entry) => `Brier ${three(entry.calibration?.brier ?? 0)}`)}${svg(area, "Calibration curve", `${diagonal(area)}${old?.calibration ? line(area, old.calibration.predicted, old.calibration.observed, "base") : ""}${line(area, predicted, observed, "best")}${dots}`)}` };
}

const RISK_NAMES = ["low", "medium", "high"];

function survivalPanel(best: Diagnostics): Panel {
  const { days, groups } = best.survival;
  const last = days.at(-1) ?? 1;
  const area = frame(WIDTH, HEIGHT, { low: 0, high: last, ticks: niceTicks(0, last, 4), format: (day) => day.toLocaleString("en-US"), title: "Days" }, { ...unitAxis("Progression-free"), format: share });
  const ends = groups.map((group) => area.y(group.survival.at(-1) ?? 0));
  const roomy = ends.every((end, index) => index === 0 || Math.abs(end - (ends[index - 1] ?? 0)) > 17);
  const labels = roomy ? groups.map((group, index) => `<text x="${area.right}" y="${(ends[index] ?? 0) - 6}" text-anchor="end">${RISK_NAMES[index]} ${share(group.survival.at(-1) ?? 0)}</text>`).join("") : "";
  const hover = hoverStrips(area, days, groups.map((group, index) => ({ label: group.label.toLowerCase(), name: RISK_NAMES[index] ?? "low", ys: group.survival })), (day) => `Day ${Math.round(day).toLocaleString("en-US")}`, share);
  return { title: "Survival by predicted risk", note: "Kaplan-Meier curves for equal thirds of patients. Wider spacing means better risk ranking.", body: `${key(groups.map((group, index) => ({ name: RISK_NAMES[index] ?? "low", label: group.label })))}${svg(area, "Kaplan-Meier survival curves", `${groups.map((group, index) => stepLine(area, days, group.survival, RISK_NAMES[index] ?? "low")).join("")}${labels}${hover}`)}` };
}

function distributionPanel(best: Diagnostics): Panel {
  const { edges, noEvent, event } = best.distribution;
  const high = Math.max(...noEvent, ...event) * 1.08 || 1;
  const low = edges[0] ?? 0;
  const top = edges.at(-1) ?? 1;
  const ticks = niceTicks(low, top, 4);
  const area = frame(WIDTH, HEIGHT, { low, high: top, ticks, format: (value) => String(value), title: "Predicted risk" }, { low: 0, high, ticks: niceTicks(0, high, 4), format: share, title: "Share of group" });
  const outline = (values: number[], name: string): string => {
    const steps = values.map((value, index) => `L${area.x(edges[index] ?? 0)} ${area.y(value)}L${area.x(edges[index + 1] ?? 0)} ${area.y(value)}`).join("");
    return `<path class="area ${name}" d="M${area.x(low)} ${area.y(0)}${steps}L${area.x(top)} ${area.y(0)}Z"/>`;
  };
  const strips = noEvent.map((value, index) => {
    const left = area.x(edges[index] ?? 0);
    const text = `Risk ${(edges[index] ?? 0).toFixed(2)} to ${(edges[index + 1] ?? 0).toFixed(2)}\n${(value * 100).toFixed(1)}%  did not progress\n${((event[index] ?? 0) * 100).toFixed(1)}%  progressed`;
    return `<g class="hit bin" data-tip="${escapeHtml(text)}"><rect x="${left}" y="${area.top}" width="${area.x(edges[index + 1] ?? 0) - left}" height="${area.bottom - area.top}"/></g>`;
  }).join("");
  return { title: "Predicted risk by outcome", note: "Less overlap means the model separates the groups better.", body: `${key([{ name: "valid", label: "Did not progress", shape: "box" }, { name: "train", label: "Progressed", shape: "box" }])}${svg(area, "Risk distribution", `${outline(noEvent, "valid")}${outline(event, "train")}${strips}`)}` };
}

function confusionPanel(best: Diagnostics): Panel {
  const { truePositive, falsePositive, falseNegative, trueNegative } = best.confusion;
  const total = Math.max(1, truePositive + falsePositive + falseNegative + trueNegative);
  const cell = (count: number, label: string, good: boolean): string => `<td style="--level:${Math.round((count / total) * 150)}%" class="${good ? "hitcell" : ""}"><b>${count.toLocaleString("en-US")}</b><span>${label}</span></td>`;
  return { title: "Confusion matrix", note: "The highest-risk patients are flagged, as many as truly progressed.", body: `<table class="matrix"><thead><tr><td></td><th scope="col">Flagged</th><th scope="col">Not flagged</th></tr></thead><tbody><tr><th scope="row">Progressed</th>${cell(truePositive, "Caught", true)}${cell(falseNegative, "Missed", false)}</tr><tr><th scope="row">Did not</th>${cell(falsePositive, "False alarm", false)}${cell(trueNegative, "Cleared", true)}</tr></tbody></table><p class="stat"><b>${share((truePositive + trueNegative) / total)}</b> accuracy <b>${share(truePositive / Math.max(1, truePositive + falseNegative))}</b> recall</p>` };
}

function learningPanel(best: Diagnostics): Panel {
  const curve = best.learningCurve;
  const title = "Learning curve";
  if (!curve) return { title, note: "", body: empty("This model type does not record a loss per iteration") };
  const { iterations, train, validation } = curve;
  const low = iterations[0] ?? 0;
  const high = iterations.at(-1) ?? 1;
  const area = frame(WIDTH, HEIGHT, { low, high, ticks: niceTicks(low, high, 5), format: String, title: "Boosting iteration" }, autoAxis([...train, ...validation], "Log loss"));
  const lowest = validation.indexOf(Math.min(...validation));
  const at = area.x(iterations[lowest] ?? low);
  const near = at > (area.left + area.right) / 2;
  const marker = `<line class="reference" stroke-dasharray="6 4" x1="${at}" x2="${at}" y1="${area.top}" y2="${area.bottom}"/><text x="${at + (near ? -7 : 7)}" y="${area.top + 10}" text-anchor="${near ? "end" : "start"}">Lowest at ${iterations[lowest]}</text>`;
  const hover = hoverStrips(area, iterations, [{ label: "train", name: "train", ys: train }, { label: "validation", name: "valid", ys: validation }], (x) => `Iteration ${x}`, three);
  const verdict = (iterations[lowest] ?? 0) >= high * NEAR_END ? "Validation loss was lowest near the end, so the model is not clearly overtrained." : "Past the dashed line, extra iterations only fit the training data.";
  return { title, note: verdict, body: `${key([{ name: "train", label: "Train" }, { name: "valid", label: "Validation" }])}${svg(area, "Learning curve", `${marker}${line(area, iterations, train, "train")}${line(area, iterations, validation, "valid")}${hover}`)}` };
}

function importancePanel(best: Diagnostics): Panel {
  const features = best.importance?.slice(0, 10) ?? [];
  const title = "Feature importance";
  if (features.length === 0) return { title, note: "", body: empty("No feature importance was recorded") };
  const most = Math.max(...features.map((feature) => feature.drop));
  return { title, note: "Loss in held-out ROC AUC when one feature is shuffled.", body: `<ol class="bars">${features.map((feature) => `<li><span title="${escapeHtml(feature.name)}">${escapeHtml(feature.name)}</span><span class="track"><i style="width:${((feature.drop / most) * 100).toFixed(1)}%"></i></span><b>${feature.drop.toFixed(4)}</b></li>`).join("")}</ol>` };
}

export function diagnosticPanels(best: Diagnostics, baseline: Diagnostics | null): Panel[] {
  const reference = baseline && baseline.runId !== best.runId ? baseline : null;
  return [rocPanel(best, reference), precisionRecallPanel(best, reference), calibrationPanel(best, reference), survivalPanel(best), distributionPanel(best), confusionPanel(best), learningPanel(best), importancePanel(best)];
}
