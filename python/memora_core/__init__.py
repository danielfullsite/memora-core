# SPDX-License-Identifier: Apache-2.0
"""Local, paired regression checks for top-1 memory retrieval."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass

__version__ = "0.2.0rc2"
from .integrity import integrity

__all__ = ["integrity", "Report", "check", "collect"]

_MAX_CASES = 100_000
_MAX_ID = 2**53 - 1
# Match JavaScript String.trim(), including U+FEFF, for browser parity.
_SPACE = "\t\n\v\f\r \xa0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(
    map(chr, range(0x2000, 0x200B))
)
_Dataset = list[dict] | Mapping[str, object]
_NoteID = str | int | None


@dataclass(frozen=True, slots=True)
class Report:
    """Aggregate outcomes. Accuracy and delta are fractions, min_accuracy is a percent."""

    total: int
    answerable: int
    baseline_hits: int
    baseline_rejected: int
    hits: int
    rejected: int
    wins: int
    losses: int
    p_value: float
    max_regressions: int
    min_accuracy: int

    @property
    def correct(self) -> int:
        return self.hits + self.rejected

    @property
    def baseline_correct(self) -> int:
        return self.baseline_hits + self.baseline_rejected

    @property
    def accuracy(self) -> float:
        return self.correct / self.total

    @property
    def baseline_accuracy(self) -> float:
        return self.baseline_correct / self.total

    @property
    def unchanged(self) -> int:
        return self.total - self.wins - self.losses

    @property
    def delta(self) -> float:
        return (self.wins - self.losses) / self.total

    @property
    def passed(self) -> bool:
        return (
            self.losses <= self.max_regressions
            and 100 * self.correct >= self.min_accuracy * self.total
        )

    def to_dict(self) -> dict:
        """Return a JSON-ready summary without questions, categories, or note IDs."""
        return {
            **asdict(self),
            "correct": self.correct,
            "baseline_correct": self.baseline_correct,
            "accuracy": self.accuracy,
            "baseline_accuracy": self.baseline_accuracy,
            "delta": self.delta,
            "unchanged": self.unchanged,
            "passed": self.passed,
        }


def _note(value: object, row: int, field: str) -> str | None:
    if value is None:
        return None
    if isinstance(value, str) and value.strip(_SPACE):
        return value.strip(_SPACE)
    if type(value) in (int, float) and abs(value) <= _MAX_ID and int(value) == value:
        return str(int(value))
    raise ValueError(f"Case {row}: {field} must be a nonempty ID, safe integer or null.")


@dataclass(frozen=True, slots=True)
class _Row:
    question: str
    category: str | None
    expected: str | None
    actual: str | None


def _rows(data: _Dataset, *, observed: bool) -> list[_Row]:
    source = data.get("cases") if isinstance(data, Mapping) else data
    if not isinstance(source, list) or not 1 <= len(source) <= _MAX_CASES:
        raise ValueError("Expected a JSON array of 1 to 100,000 cases or an object with cases.")
    rows = []
    seen = set()
    for i, row in enumerate(source, 1):
        if (
            not isinstance(row, Mapping)
            or "expected" not in row
            or (observed and "actual" not in row)
        ):
            raise ValueError(f"Case {i}: missing required fields.")
        question, category = row.get("question"), row.get("category")
        if not isinstance(question, str) or not question.strip(_SPACE):
            raise ValueError(f"Case {i}: a nonempty question is required.")
        if category is not None and not isinstance(category, str):
            raise ValueError(f"Case {i}: category must be text or null.")
        question = question.strip(_SPACE)
        category = (category or "").strip(_SPACE) or None
        key = (category, question)
        if key in seen:
            raise ValueError(f"Case {i}: duplicate question in the same category.")
        seen.add(key)
        expected = _note(row["expected"], i, "expected")
        actual = _note(row["actual"], i, "actual") if observed else None
        rows.append(_Row(question, category, expected, actual))
    return rows


def collect(cases: _Dataset, callback: Callable[[str], _NoteID]) -> list[dict]:
    """Validate all labels first, then call callback(question) in order, once per row."""
    results = []
    for i, row in enumerate(_rows(cases, observed=False), 1):
        actual = _note(callback(row.question), i, "callback result")
        item = {"question": row.question, "expected": row.expected, "actual": actual}
        if row.category is not None:
            item["category"] = row.category
        results.append(item)
    return results


def _mcnemar(wins: int, losses: int) -> float:
    """Two-sided binomial tail, scaled by the modal weight to avoid large factorials."""
    n = wins + losses
    cutoff = min(wins, losses)
    mode = n // 2
    if cutoff == mode:
        return 1.0
    weight = 1.0
    half = 1.0 if n % 2 else 0.5
    tail = 0.0
    for k in range(mode, 0, -1):
        weight *= k / (n - k + 1)
        if not weight:
            break
        half += weight
        if k - 1 <= cutoff:
            tail += weight
    return tail / half


def check(
    baseline: _Dataset,
    candidate: _Dataset,
    *,
    max_regressions: int = 0,
    min_accuracy: int = 0,
) -> Report:
    """Check paired top-1 outcomes and enforce both inclusive limits."""
    if type(max_regressions) is not int or not 0 <= max_regressions <= _MAX_CASES:
        raise ValueError("max_regressions must be an integer from 0 to 100000.")
    if type(min_accuracy) is not int or not 0 <= min_accuracy <= 100:
        raise ValueError("min_accuracy must be an integer from 0 to 100.")
    left = _rows(baseline, observed=True)
    right = _rows(candidate, observed=True)
    if len(left) != len(right):
        raise ValueError("The two runs must contain the same number of cases.")

    wins = losses = answerable = hits = rejected = old_hits = old_rejected = 0
    for i, (a, b) in enumerate(zip(left, right, strict=True), 1):
        if (a.category, a.question) != (b.category, b.question):
            raise ValueError(f"Case {i}: align questions and categories in the same order.")
        if a.expected != b.expected:
            raise ValueError(f"Case {i}: expected note IDs differ.")
        was_correct = a.expected == a.actual
        correct = b.expected == b.actual
        wins += correct and not was_correct
        losses += was_correct and not correct
        if a.expected is None:
            old_rejected += was_correct
            rejected += correct
        else:
            answerable += 1
            old_hits += was_correct
            hits += correct
    return Report(
        total=len(left),
        answerable=answerable,
        baseline_hits=old_hits,
        baseline_rejected=old_rejected,
        hits=hits,
        rejected=rejected,
        wins=wins,
        losses=losses,
        p_value=_mcnemar(wins, losses),
        max_regressions=max_regressions,
        min_accuracy=min_accuracy,
    )
