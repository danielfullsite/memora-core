"""Create an ordered result without storing the questions or trace contents."""
from re import fullmatch

from . import check, _rows


def paired_receipt(baseline, candidate, *, critical=(), min_accuracy=0, max_regressions=0):
    scores = check(baseline, candidate, min_accuracy=min_accuracy, max_regressions=max_regressions)
    total = scores.total
    if not (max_regressions <= total <= 2000 and isinstance(critical, (list, tuple))):
        raise ValueError("Invalid paired receipt policy")
    if any(type(idx) is not int or not 0 <= idx < total for idx in critical):
        raise ValueError("Critical case index out of bounds")
    required = set(critical)
    if len(required) != len(critical):
        raise ValueError("Repeated critical case")

    original = _rows(baseline, observed=True)
    revised = _rows(candidate, observed=True)
    submitted = candidate if isinstance(candidate, list) else candidate["cases"]
    outcomes = []
    misses = 0
    for idx, (old, new) in enumerate(zip(original, revised, strict=True)):
        before = old.expected == old.actual
        after = new.expected == new.actual
        if before == after:
            change = "kept" if after else "existing"
        else:
            change = "fix" if after else "regression"
        if idx in required and not after:
            misses += 1
        row = dict(number=idx + 1, before=before, after=after, change=change, critical=idx in required)
        if "evidence" in submitted[idx]:
            evidence = submitted[idx]["evidence"]
            if not isinstance(evidence, dict) or list(evidence) != ["sha256"]:
                raise ValueError("Expected a trace digest only")
            digest = evidence["sha256"]
            if not isinstance(digest, str) or not fullmatch(r"[0-9a-f]{64}", digest):
                raise ValueError("Invalid trace digest")
            row["evidence"] = {"sha256": digest}
        outcomes.append(row)
    return {
        "schema": "memora.paired.v1",
        "status": "PASS" if scores.passed and not misses else "FAIL",
        "minAccuracy": min_accuracy,
        "maxRegressions": max_regressions,
        "accuracyPassed": scores.correct * 100 >= min_accuracy * total,
        "total": total,
        "baselineCorrect": scores.baseline_correct,
        "correct": scores.correct,
        "regressions": scores.losses,
        "fixes": scores.wins,
        "criticalFailures": misses,
        "cases": outcomes,
    }
