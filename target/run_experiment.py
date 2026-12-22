"""Frozen experiment entry point: run the editable trainer, then score it independently."""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

from path_safety import safe_output_path
from score import FrozenScorer
from synthetic_fixture import create_synthetic_fixture

TRAINER = Path(__file__).resolve().parent / "train.py"


def resolve_data_dir(requested: Path | None) -> Path:
    """Use the explicit data directory or the documented environment fallback."""
    if requested is not None:
        return requested.resolve()
    configured = os.environ.get("EPOCHSHIFT_DATA_DIR")
    if configured:
        return Path(configured).resolve()
    raise ValueError("Provide --data-dir or set EPOCHSHIFT_DATA_DIR")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--synthetic", action="store_true")
    args = parser.parse_args()
    data_dir = resolve_data_dir(args.data_dir)
    if args.synthetic:
        create_synthetic_fixture(data_dir, args.seed)
    output_dir = safe_output_path(args.out)
    candidate_dir = output_dir / "candidate"
    candidate_dir.mkdir(parents=True, exist_ok=True)
    # Labels, folds, and scoring code are loaded before any candidate code can run.
    scorer = FrozenScorer(data_dir, args.seed)
    subprocess.run(
        [sys.executable, str(TRAINER), "--data-dir", str(data_dir), "--out", str(candidate_dir), "--seed", str(args.seed), "--run-id", args.run_id],
        check=True,
    )
    scorer.score(candidate_dir, output_dir, args.run_id)


if __name__ == "__main__":
    main()
