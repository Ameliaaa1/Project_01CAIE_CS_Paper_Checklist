#!/usr/bin/env python3
"""Run the same full-corpus native and candidate audits before and after repairs."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import subprocess
import sys

here = Path(__file__).resolve().parent
helpers = here / "gate1-r2-audit"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--phase", choices=["before", "after"], required=True)
parser.add_argument("--root", type=Path, default=here.parent)
parser.add_argument("--validation", type=Path, required=True)
parser.add_argument("--candidate", type=Path, required=True)
parser.add_argument("--output", type=Path, required=True)
args = parser.parse_args()

with args.candidate.open() as index:
    child_count = sum(len(json.loads(line.rstrip(",\n")).get("children", []))
                      for line in index if line.startswith('{"contractName"'))

with TemporaryDirectory(prefix="paperlens-gate1-r2-audit-") as name:
    directory = Path(name)
    commands = [
        ["node", helpers / "scan-native-geometry.cjs", args.root, directory / "geometry.json"],
        [sys.executable, helpers / "scan-symbol-fonts.py", args.root, directory / "symbol-fonts.json"],
        ["node", helpers / "boundaries.js", args.root, args.candidate, directory / "boundary.json", str(child_count)],
        ["node", helpers / "pseudocode.js", args.root, args.candidate, args.validation, directory / "pseudocode.json"],
        [sys.executable, helpers / "figures.py", "--root", args.root, "--candidate", args.candidate,
         "--validation", args.validation, "--output", directory / "figures.json"],
    ]
    with ThreadPoolExecutor(max_workers=len(commands)) as executor:
        runs = [executor.submit(subprocess.run, command, check=True) for command in commands]
        for run in runs:
            run.result()
    subprocess.run([sys.executable, helpers / "combine.py", args.phase, args.root, args.validation,
                    args.candidate, args.output, directory], check=True)
