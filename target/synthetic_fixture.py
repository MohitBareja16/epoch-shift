"""Generate a small deterministic survival dataset for offline checks."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from path_safety import safe_output_path


def create_synthetic_fixture(output_dir: str | Path, seed: int = 42, rows: int = 60) -> Path:
    """Write a reproducible primary training table and return its path."""
    if rows < 10:
        raise ValueError("Synthetic fixture requires at least 10 rows")
    destination = safe_output_path(output_dir)
    destination.mkdir(parents=True, exist_ok=True)
    generator = np.random.default_rng(seed)
    risk = generator.normal(size=rows)
    event_probability = 1.0 / (1.0 + np.exp(-risk))
    progress = (generator.random(rows) < event_probability).astype(int)
    days = np.maximum(1, (500 - risk * 80 + generator.normal(0, 45, rows)).astype(int))
    frame = pd.DataFrame({
        "USUBJID": [f"SYN-{index:04d}" for index in range(rows)],
        "PROGRESS": progress,
        "PROGRESSDAY": days,
        "AGE": np.clip(60 + risk * 8 + generator.normal(0, 4, rows), 18, 90),
        "BIOMARKER": risk + generator.normal(0, 0.35, rows),
        "STAGE": np.where(risk > 0, 3, 2),
    })
    frame.to_csv(destination / "train.csv", index=False, encoding="utf-8")
    return destination
