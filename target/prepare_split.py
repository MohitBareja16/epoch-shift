"""Frozen deterministic five-fold survival split builder."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

import pandas as pd
from sklearn.model_selection import StratifiedKFold

from path_safety import safe_output_path
from synthetic_fixture import create_synthetic_fixture


def compute_split_hash(assignments: list[tuple[str, int]]) -> str:
    """Hash sorted subject/fold assignments using canonical JSON encoding."""
    canonical = json.dumps(sorted(assignments), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def prepare(data_dir: Path, seed: int, split_path: Path | None = None) -> dict[str, object]:
    """Create fold assignments and optionally save them to a writable path."""
    frame = pd.read_csv(data_dir / "train.csv", encoding="utf-8")
    required = {"USUBJID", "PROGRESS"}
    missing = required.difference(frame.columns)
    if missing:
        raise ValueError(f"train.csv is missing required columns: {', '.join(sorted(missing))}")
    if frame["USUBJID"].isna().any() or frame["USUBJID"].duplicated().any():
        raise ValueError("USUBJID values must be non-null and unique")
    if frame["PROGRESS"].isna().any():
        raise ValueError("PROGRESS values must be non-null")
    splitter = StratifiedKFold(n_splits=5, shuffle=True, random_state=seed)
    folds = [-1] * len(frame)
    for fold, (_, valid_indices) in enumerate(splitter.split(frame, frame["PROGRESS"]), start=0):
        for index in valid_indices:
            folds[int(index)] = fold
    pairs = [(str(subject), folds[index]) for index, subject in enumerate(frame["USUBJID"].tolist())]
    result: dict[str, object] = {"assignments": pairs, "split_hash": compute_split_hash(pairs)}
    if split_path is not None:
        destination = safe_output_path(split_path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        with destination.open("w", encoding="utf-8") as output:
            json.dump(result, output, ensure_ascii=False, separators=(",", ":"))
            output.write("\n")
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", type=Path, default=Path("target/data"))
    parser.add_argument("--synthetic", action="store_true")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--split-out", type=Path)
    args = parser.parse_args()
    if args.synthetic:
        create_synthetic_fixture(args.data_dir, args.seed)
    split_path = args.split_out
    is_kaggle_input = args.data_dir == Path("/kaggle/input") or Path("/kaggle/input") in args.data_dir.parents
    if split_path is None and (args.synthetic or (not is_kaggle_input and os.access(args.data_dir, os.W_OK))):
        split_path = args.data_dir / "split.json"
    result = prepare(args.data_dir, args.seed, split_path=split_path)
    print(result["split_hash"])


if __name__ == "__main__":
    main()
