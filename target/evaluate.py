"""Frozen metric and metric-payload validation helpers."""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np


def harrell_c_index(progress: np.ndarray, progress_day: np.ndarray, risk_score: np.ndarray) -> float:
    """Compute Harrell's concordance: greater risk means earlier event."""
    events = np.asarray(progress, dtype=int)
    times = np.asarray(progress_day, dtype=float)
    risks = np.asarray(risk_score, dtype=float)
    if events.ndim != 1 or times.ndim != 1 or risks.ndim != 1 or not (len(events) == len(times) == len(risks)):
        raise ValueError("progress, progress_day, and risk_score must be equal-length vectors")
    if len(events) == 0 or not np.isfinite(times).all() or not np.isfinite(risks).all():
        raise ValueError("Survival arrays must be non-empty and finite")
    if not np.isin(events, [0, 1]).all():
        raise ValueError("PROGRESS must contain only 0 (censored) or 1 (event)")
    concordant = 0.0
    comparable = 0
    for earlier in np.flatnonzero(events == 1):
        later_mask = times > times[earlier]
        later_risks = risks[later_mask]
        earlier_risk = risks[earlier]
        comparable += int(later_risks.size)
        concordant += float(np.count_nonzero(earlier_risk > later_risks))
        concordant += 0.5 * float(np.count_nonzero(earlier_risk == later_risks))
    if comparable == 0:
        raise ValueError("No comparable event/censoring pairs for Harrell's C-index")
    return concordant / comparable


def assert_finite_scores(scores: list[float]) -> None:
    """Reject empty, non-numeric, NaN, and infinite scores."""
    if not scores or any(not math.isfinite(score) for score in scores):
        raise ValueError("Scores must be a non-empty list of finite numbers")


def verify_split_hash(metrics_path: str | Path, expected_hash: str) -> None:
    """Verify the payload references the frozen split."""
    with Path(metrics_path).open(encoding="utf-8") as source:
        payload: Any = json.load(source)
    if not isinstance(payload, dict) or payload.get("splitHash") != expected_hash:
        raise ValueError("metrics splitHash does not match expected split_hash")
