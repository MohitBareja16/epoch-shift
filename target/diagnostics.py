"""Frozen model diagnostics: standard evaluation curves computed from verified out-of-fold risks.

Everything written here is binned or sampled on a fixed grid, so no single patient's values appear.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.metrics import average_precision_score, brier_score_loss, precision_recall_curve, roc_auc_score, roc_curve

from evaluate import harrell_c_index

GRID_POINTS = 41
HISTOGRAM_BINS = 16
CALIBRATION_BINS = 8
BOOTSTRAP_ROUNDS = 200
MAX_EXPLAIN_BYTES = 200_000
RISK_GROUPS = ("Low risk", "Medium risk", "High risk")


def rounded(values: np.ndarray) -> list[float]:
    return [round(float(value), 5) for value in values]


def score_interval(events: np.ndarray, times: np.ndarray, risks: np.ndarray, seed: int) -> list[float] | None:
    """Bootstrap patients for a 95% interval around the pooled C-index."""
    generator = np.random.default_rng(seed)
    scores: list[float] = []
    for _ in range(BOOTSTRAP_ROUNDS):
        sample = generator.integers(0, len(events), len(events))
        try:
            scores.append(harrell_c_index(events[sample], times[sample], risks[sample]))
        except ValueError:
            continue
    return rounded(np.percentile(scores, [2.5, 97.5])) if len(scores) >= BOOTSTRAP_ROUNDS // 2 else None


def ranking_curves(events: np.ndarray, risks: np.ndarray) -> dict[str, Any]:
    """ROC and precision-recall curves on a fixed grid, with exact areas."""
    grid = np.linspace(0.0, 1.0, GRID_POINTS)
    false_positive, true_positive, _ = roc_curve(events, risks)
    precision, recall, _ = precision_recall_curve(events, risks)
    reachable = [float(precision[recall >= level - 1e-12].max()) for level in grid]
    return {
        "roc": {"auc": round(float(roc_auc_score(events, risks)), 5), "x": rounded(grid), "y": rounded(np.interp(grid, false_positive, true_positive))},
        "pr": {"ap": round(float(average_precision_score(events, risks)), 5), "prevalence": round(float(events.mean()), 5), "x": rounded(grid), "y": rounded(np.asarray(reachable))},
    }


def calibration(events: np.ndarray, risks: np.ndarray) -> dict[str, Any] | None:
    """Predicted against observed rates in equal-sized bins; only meaningful for probabilities."""
    if risks.min() < 0 or risks.max() > 1:
        return None
    bins = [part for part in np.array_split(np.argsort(risks, kind="stable"), CALIBRATION_BINS) if len(part) >= 5]
    return {
        "predicted": rounded(np.asarray([risks[part].mean() for part in bins])),
        "observed": rounded(np.asarray([events[part].mean() for part in bins])),
        "brier": round(float(brier_score_loss(events, risks)), 5),
    }


def distribution(events: np.ndarray, risks: np.ndarray) -> dict[str, Any]:
    """Share of each outcome group falling in each risk bin."""
    edges = np.histogram_bin_edges(risks, bins=HISTOGRAM_BINS)
    shares = [np.histogram(risks[events == value], bins=edges)[0] / max(1, int((events == value).sum())) for value in (0, 1)]
    return {"edges": rounded(edges), "noEvent": rounded(shares[0]), "event": rounded(shares[1])}


def kaplan_meier(events: np.ndarray, times: np.ndarray, grid: np.ndarray) -> np.ndarray:
    """Progression-free share at each grid time."""
    survival = np.ones(len(grid))
    current = 1.0
    for moment in np.unique(times[events == 1]):
        current *= 1.0 - float(((times == moment) & (events == 1)).sum()) / float((times >= moment).sum())
        survival[grid >= moment] = current
    return survival


def survival_by_risk(events: np.ndarray, times: np.ndarray, risks: np.ndarray) -> dict[str, Any]:
    """Kaplan-Meier curves for thirds of patients ordered by predicted risk."""
    grid = np.linspace(0.0, float(times.max()), GRID_POINTS)
    thirds = np.array_split(np.argsort(risks, kind="stable"), len(RISK_GROUPS))
    groups = [{"label": label, "patients": len(part), "survival": rounded(kaplan_meier(events[part], times[part], grid))} for label, part in zip(RISK_GROUPS, thirds)]
    return {"days": rounded(grid), "groups": groups}


def confusion(events: np.ndarray, risks: np.ndarray) -> dict[str, int]:
    """Flag as many patients as truly progressed, so any ranking model can be compared."""
    flagged = np.zeros(len(events), dtype=int)
    flagged[np.argsort(-risks, kind="stable")[: int(events.sum())]] = 1
    return {
        "truePositive": int(((flagged == 1) & (events == 1)).sum()), "falsePositive": int(((flagged == 1) & (events == 0)).sum()),
        "falseNegative": int(((flagged == 0) & (events == 1)).sum()), "trueNegative": int(((flagged == 0) & (events == 0)).sum()),
    }


def read_training_notes(candidate_dir: Path) -> dict[str, Any] | None:
    """Pass through the trainer's own learning curve and feature importance, if it wrote any."""
    path = candidate_dir / "explain.json"
    if not path.is_file() or path.stat().st_size > MAX_EXPLAIN_BYTES:
        return None
    try:
        parsed: Any = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None


def build_diagnostics(events: np.ndarray, times: np.ndarray, risks: np.ndarray, seed: int) -> dict[str, Any]:
    """Collect every curve that needs only outcomes and risks."""
    return {
        "patients": len(events), "events": int(events.sum()),
        "cvInterval": score_interval(events, times, risks, seed),
        **ranking_curves(events, risks),
        "calibration": calibration(events, risks),
        "distribution": distribution(events, risks),
        "survival": survival_by_risk(events, times, risks),
        "confusion": confusion(events, risks),
    }
