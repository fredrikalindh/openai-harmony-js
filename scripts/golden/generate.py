"""Record golden cases from upstream openai_harmony.

Runs upstream's own test suite (cloned at the tag of the installed openai-harmony
version) plus test_extra_cases.py under the golden_recorder plugin and writes
test/golden/cases.jsonl: a header line, then one case per line.

    python scripts/golden/generate.py            # write the cases
    python scripts/golden/generate.py --check    # fail if the committed cases differ

Requires the packages in requirements.txt. Upstream downloads its vocabulary on
first use; set TIKTOKEN_ENCODINGS_BASE to a folder holding o200k_base.tiktoken
where that host is unreachable.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from importlib.metadata import version
from pathlib import Path

from upstream_cases import write_or_check

UPSTREAM_REPO = "https://github.com/openai/harmony"
UPSTREAM_TAG = f"v{version('openai-harmony')}"
HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent.parent
CASES_FILE = REPO_ROOT / "test" / "golden" / "cases.jsonl"


def record(upstream_dir: Path) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "cases.json"
        env = {**os.environ, "GOLDEN_OUT": str(out), "PYTHONPATH": str(HERE)}
        subprocess.run(
            [
                sys.executable, "-m", "pytest", "-q", "-p", "golden_recorder", "-p", "no:cacheprovider",
                str(upstream_dir / "tests" / "test_harmony.py"),
                str(HERE / "test_extra_cases.py"),
            ],
            cwd=REPO_ROOT,
            env=env,
            check=True,
        )
        cases = json.loads(out.read_text(encoding="utf-8"))
    header = {
        "upstream": {
            "repository": UPSTREAM_REPO,
            "tests": UPSTREAM_TAG,
            "package": f"openai-harmony=={version('openai-harmony')}",
        }
    }
    lines = [json.dumps(item, ensure_ascii=False) for item in [header, *cases]]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="compare instead of writing")
    parser.add_argument("--upstream-dir", type=Path, help="existing upstream checkout at the tag")
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as tmp:
        upstream = args.upstream_dir
        if upstream is None:
            upstream = Path(tmp) / "harmony"
            subprocess.run(
                ["git", "clone", "--quiet", "--depth", "1", "--branch", UPSTREAM_TAG, UPSTREAM_REPO, str(upstream)],
                check=True,
            )
        rendered = record(upstream)

    return write_or_check(CASES_FILE, rendered, args.check)

if __name__ == "__main__":
    sys.exit(main())
