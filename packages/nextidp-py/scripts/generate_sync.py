"""Write src/nextidp/_sync from src/nextidp/_async. With --check, fail when it's out of date."""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

import unasync

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "src" / "nextidp" / "_async"
TARGET = ROOT / "src" / "nextidp" / "_sync"
REPLACEMENTS = {
    "_async": "_sync",
    "_compat_async": "_compat_sync",
    "AsyncClient": "Client",
    "aclose": "close",
    "async_auth_flow": "sync_auth_flow",
}


def generate(into: Path) -> None:
    into.mkdir(parents=True, exist_ok=True)
    for stale in into.glob("*.py"):
        stale.unlink()
    rule = unasync.Rule(str(SOURCE), str(into), additional_replacements=REPLACEMENTS)
    unasync.unasync_files([str(path) for path in sorted(SOURCE.glob("*.py"))], [rule])
    ruff = [sys.executable, "-m", "ruff"]
    config = ["--config", str(ROOT / "pyproject.toml")]
    subprocess.run([*ruff, "check", "--fix-only", "--quiet", *config, str(into)], check=True)  # noqa: S603
    subprocess.run([*ruff, "format", "--quiet", *config, str(into)], check=True)  # noqa: S603


def is_current() -> bool:
    with tempfile.TemporaryDirectory() as scratch:
        fresh = Path(scratch) / "_sync"
        generate(fresh)
        names = sorted(path.name for path in fresh.glob("*.py"))
        if names != sorted(path.name for path in TARGET.glob("*.py")):
            return False
        return all(
            (fresh / name).read_text().splitlines() == (TARGET / name).read_text().splitlines()
            for name in names
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail when _sync is out of date")
    if parser.parse_args().check:
        if is_current():
            return 0
        sys.stderr.write("src/nextidp/_sync is out of date: run scripts/generate_sync.py\n")
        return 1
    generate(TARGET)
    return 0


if __name__ == "__main__":
    sys.exit(main())
