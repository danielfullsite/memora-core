# SPDX-License-Identifier: Apache-2.0
"""Run Memora Checks in a terminal or a CI job."""

from __future__ import annotations

import sys
import argparse
import json
import os
import stat
from pathlib import Path

from . import Report, __version__, check, integrity

_MAX_BYTES = 64 * 1024 * 1024


class _Once(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):
        if getattr(namespace, self.dest) is not None:
            parser.error(f"Supply {option_string} only once.")
        setattr(namespace, self.dest, values)


def _integer(value: str) -> int:
    if not value.isascii() or not value.isdecimal():
        raise argparse.ArgumentTypeError("expected a nonnegative integer")
    return int(value)


def _reject_constant(_):
    raise ValueError("Nonstandard JSON number.")


def _read(path: Path, label: str):
    try:
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_BYTES:
            raise ValueError(f"The {label} must be a regular file up to 64 MiB.")
        with path.open("rb") as stream:
            raw = stream.read(_MAX_BYTES + 1)
    except OSError:
        raise ValueError(f"Cannot read the {label} file.") from None
    if len(raw) > _MAX_BYTES:
        raise ValueError(f"The {label} file exceeds 64 MiB.")
    try:
        return json.loads(raw.decode("utf-8-sig"), parse_constant=_reject_constant)
    except (ValueError, RecursionError):
        raise ValueError(f"Invalid UTF-8 JSON in the {label} file.") from None


def _summary(r: Report) -> str:
    status = "PASS" if r.passed else "FAIL"
    return (
        f"## Memora Checks · {status}\n\n"
        f"{r.total} cases · {r.wins} improved · {r.losses} regressed · {r.unchanged} unchanged\n\n"
        "| Metric | Baseline | Candidate |\n"
        "| --- | ---: | ---: |\n"
        f"| Accuracy | {r.baseline_accuracy:.2%} | {r.accuracy:.2%} |\n"
        f"| Correct first notes | {r.baseline_hits} | {r.hits} |\n"
        f"| Correct abstentions | {r.baseline_rejected} | {r.rejected} |\n\n"
        f"Change {100 * r.delta:+.2f} pp · maximum regressions {r.max_regressions} "
        f"· minimum accuracy {r.min_accuracy}%\n\n"
    )


def _append_summary(report: Report, baseline: Path, candidate: Path) -> None:
    destination = os.environ.get("GITHUB_STEP_SUMMARY")
    if not destination:
        raise ValueError("--github-summary requires GITHUB_STEP_SUMMARY.")
    path = Path(destination)
    try:
        if path.exists() and not path.is_file():
            raise ValueError("GITHUB_STEP_SUMMARY must be a regular file.")
        with path.open("a", encoding="utf-8") as stream:
            output = os.fstat(stream.fileno())
            if any(os.path.samestat(output, src.stat()) for src in (baseline, candidate)):
                raise ValueError("GITHUB_STEP_SUMMARY must be separate from both inputs.")
            stream.write(_summary(report))
    except OSError:
        raise ValueError("Cannot append to GITHUB_STEP_SUMMARY.") from None


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args[:1] == ["--integrity"]:
        try:
            data = _read(Path(args[1]), "integrity") if len(args) == 2 else None
        except (OSError, ValueError):
            data = None
        result = integrity(data)
        print(json.dumps(result))
        return {"PASS": 0, "BLOCK": 1, "HOLD": 2}[result["decision"]]
    parser = argparse.ArgumentParser(
        description="Compare memory retrieval runs in the same case order.",
        allow_abbrev=False,
    )
    parser.add_argument("baseline", type=Path, help="baseline JSON")
    parser.add_argument("candidate", type=Path, help="candidate JSON")
    parser.add_argument(
        "--max-regressions",
        type=_integer,
        action=_Once,
        help="allowed newly incorrect cases (0–100000, default 0)",
    )
    parser.add_argument(
        "--min-accuracy",
        type=_integer,
        action=_Once,
        help="required candidate percentage (0–100, default 0)",
    )
    parser.add_argument("--json", action="store_true", help="print aggregate JSON")
    parser.add_argument(
        "--github-summary",
        action="store_true",
        help="append aggregate Markdown to GITHUB_STEP_SUMMARY",
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args(argv)
    try:
        report = check(
            _read(args.baseline, "baseline"),
            _read(args.candidate, "candidate"),
            max_regressions=args.max_regressions or 0,
            min_accuracy=args.min_accuracy or 0,
        )
        if args.github_summary:
            _append_summary(report, args.baseline, args.candidate)
    except ValueError as exc:
        parser.error(str(exc))
    print(json.dumps(report.to_dict()) if args.json else _summary(report).rstrip())
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
