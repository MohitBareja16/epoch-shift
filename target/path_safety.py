"""Validate writable output locations before creating directories or files."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path


def safe_output_path(path: str | Path, allowed_bases: tuple[str | Path, ...] | None = None) -> Path:
    """Resolve a path and reject NULs or destinations outside trusted writable roots."""
    raw_path = str(path)
    if "\x00" in raw_path:
        raise ValueError("Output path must not contain NUL bytes")
    try:
        resolved = Path(raw_path).resolve()
        bases = allowed_bases or (Path.cwd(), Path(tempfile.gettempdir()), Path("/kaggle/working"))
        resolved_bases = [Path(base).resolve() for base in bases]
    except (OSError, RuntimeError, ValueError) as error:
        raise ValueError(f"Invalid output path: {error}") from error
    for base in resolved_bases:
        try:
            if os.path.commonpath((str(base), str(resolved))) == str(base):
                return resolved
        except ValueError:
            continue
    allowed = ", ".join(str(base) for base in resolved_bases)
    raise ValueError(f"Output path '{resolved}' escapes allowed bases: {allowed}")
