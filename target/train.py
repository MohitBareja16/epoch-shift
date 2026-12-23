"""Baseline cross-validated Day-99 progression-risk trainer."""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.ensemble import BaggingRegressor, HistGradientBoostingRegressor
from sklearn.impute import SimpleImputer
from sklearn.pipeline import make_pipeline

from evaluate import assert_finite_scores, harrell_c_index
from explain import TrainingNotes
from prepare_split import prepare
from path_safety import safe_output_path
from synthetic_fixture import create_synthetic_fixture

RELATIONAL_TABLES = ("ECG", "ECOG", "PriorMED", "PriorRAD", "PriorSUR", "QS1", "QS2", "VS")


def load_dataset(data_dir: Path) -> pd.DataFrame:
    """Read primary and optional tables, aggregating repeated subject rows."""
    primary_path = data_dir / "train.csv"
    if not primary_path.is_file():
        raise FileNotFoundError(f"Training table not found: {primary_path}")
    primary = pd.read_csv(primary_path, encoding="utf-8")
    for column in ("USUBJID", "PROGRESS", "PROGRESSDAY"):
        if column not in primary.columns:
            raise ValueError(f"train.csv is missing required column {column}")
    frame = primary.copy()
    for table_name in RELATIONAL_TABLES:
        table_path = data_dir / "train" / f"{table_name}.csv"
        if not table_path.is_file():
            table_path = data_dir / f"{table_name}.csv"
        if not table_path.is_file():
            continue
        table = pd.read_csv(table_path, encoding="utf-8")
        if "USUBJID" not in table.columns:
            continue
        numeric = table.select_dtypes(include=[np.number]).columns.tolist()
        if not numeric:
            continue
        aggregated = table.groupby("USUBJID", as_index=False)[numeric].mean()
        aggregated = aggregated.rename(columns={name: f"{table_name}_{name}" for name in numeric})
        frame = frame.merge(aggregated, on="USUBJID", how="left", validate="one_to_one")
    return frame


def numeric_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Select numeric predictors and replace missing values by training medians."""
    excluded = {"PROGRESS", "PROGRESSDAY"}
    candidates = frame.drop(columns=["USUBJID"], errors="ignore").select_dtypes(include=[np.number])
    features = candidates.drop(columns=list(excluded.intersection(candidates.columns)))
    if features.empty:
        raise ValueError("No numeric predictor columns found in train.csv or relational tables")
    return features.replace([np.inf, -np.inf], np.nan)


def martingale_residuals(events: np.ndarray, times: np.ndarray) -> np.ndarray:
    """Return event minus Nelson-Aalen cumulative hazard, computed from these rows only."""
    event_times, event_counts = np.unique(times[events == 1], return_counts=True)
    at_risk = len(times) - np.searchsorted(np.sort(times), event_times, side="left")
    cumulative_hazard = np.concatenate(([0.0], np.cumsum(event_counts / at_risk)))
    return events - cumulative_hazard[np.searchsorted(event_times, times, side="right")]


def train(data_dir: Path, output_dir: Path, seed: int, run_id: str) -> dict[str, Any]:
    """Fit seeded fold models and write the MetricPayload contract."""
    started = time.monotonic()
    frame = load_dataset(data_dir)
    output_dir = safe_output_path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    split = prepare(data_dir, seed, split_path=output_dir / "split.json")
    assignments = split["assignments"]
    if not isinstance(assignments, list):
        raise ValueError("Invalid split assignments")
    fold_values = [int(pair[1]) for pair in assignments]
    if len(fold_values) != len(frame):
        raise ValueError("Split assignment count does not match training data")
    predictors = numeric_features(frame)
    target = frame["PROGRESS"].astype(int).to_numpy()
    times = frame["PROGRESSDAY"].astype(float).to_numpy()
    fold_scores: list[float] = []
    all_risks = np.full(len(frame), np.nan)
    notes = TrainingNotes(seed)
    for fold in range(5):
        train_indices = np.flatnonzero(np.asarray(fold_values) != fold)
        valid_indices = np.flatnonzero(np.asarray(fold_values) == fold)
        model = make_pipeline(SimpleImputer(strategy="median"), BaggingRegressor(estimator=HistGradientBoostingRegressor(max_iter=25, max_leaf_nodes=3, learning_rate=0.08, random_state=seed + fold), n_estimators=25, max_samples=0.8, bootstrap=False, max_features=1.0, random_state=seed + fold))
        model.fit(predictors.iloc[train_indices], martingale_residuals(target[train_indices], times[train_indices]))
        risk = model.predict(predictors.iloc[valid_indices])
        all_risks[valid_indices] = risk
        fold_scores.append(harrell_c_index(target[valid_indices], times[valid_indices], risk))
        notes.add_fold(model, predictors.iloc[train_indices], target[train_indices], predictors.iloc[valid_indices], target[valid_indices])
    if not np.isfinite(all_risks).all():
        raise ValueError("Cross-validation did not produce a risk score for every row")
    pd.DataFrame({"USUBJID": frame["USUBJID"].astype(str), "risk": all_risks}).to_csv(output_dir / "oof.csv", index=False, encoding="utf-8")
    notes.write(output_dir)
    cv_score = harrell_c_index(target, times, all_risks)
    assert_finite_scores(fold_scores + [cv_score])
    full_model = make_pipeline(SimpleImputer(strategy="median"), BaggingRegressor(estimator=HistGradientBoostingRegressor(max_iter=25, max_leaf_nodes=3, learning_rate=0.08, random_state=seed), n_estimators=25, max_samples=0.8, bootstrap=False, max_features=1.0, random_state=seed))
    full_model.fit(predictors, martingale_residuals(target, times))
    train_score = harrell_c_index(target, times, full_model.predict(predictors))
    metrics: dict[str, Any] = {
        "schemaVersion": 1, "runId": run_id, "splitHash": split["split_hash"], "seed": seed,
        "metricName": "harrell_c_index", "cvScore": cv_score, "trainScore": train_score,
        "foldScores": fold_scores, "durationSeconds": time.monotonic() - started,
        "modelFamily": "HistGradientBoostingRegressor", "featureCount": int(predictors.shape[1]),
    }
    with (output_dir / "metrics.json").open("w", encoding="utf-8") as destination:
        json.dump(metrics, destination, allow_nan=False, indent=2)
        destination.write("\n")
    return metrics


def resolve_data_dir(requested: Path | None, synthetic: bool, seed: int) -> Path:
    """Resolve explicit, synthetic, Kaggle-mounted, or local training data."""
    if synthetic:
        destination = requested or Path("target/data-synthetic")
        create_synthetic_fixture(destination, seed)
        return destination
    if requested is not None:
        return requested
    kaggle_path = Path("/kaggle/input/novartis-breastcancer")
    if kaggle_path.is_dir():
        return kaggle_path
    environment_path = os.environ.get("EPOCHSHIFT_DATA_DIR")
    if environment_path:
        return Path(environment_path)
    raise ValueError("Provide --data-dir or run on Kaggle with the competition dataset mounted")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--run-id", default="run-000")
    parser.add_argument("--synthetic", action="store_true")
    args = parser.parse_args()
    data_dir = resolve_data_dir(args.data_dir, args.synthetic, args.seed)
    train(data_dir, args.out, args.seed, args.run_id)


if __name__ == "__main__":
    main()
