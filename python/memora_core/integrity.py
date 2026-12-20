# SPDX-License-Identifier: Apache-2.0
"""Memora Integrity v1. Mirrors the JS engine with no network or runtime dependency."""
import re


def _id(value):
    return isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", value)


def _ids(value):
    return isinstance(value, list) and len(value) <= 100 and all(map(_id, value))


def _integer(value):
    return type(value) in (int, float) and 1 <= value <= 100 and value == int(value)


def integrity(data):
    invalid = dict(version=1, decision="HOLD", reasons=["invalid_contract"], rows=[])
    if not isinstance(data, dict) or set(data) != {"version", "k", "cases"}:
        return invalid
    k, cases = data["k"], data["cases"]
    if not _integer(data["version"]) or data["version"] != 1 or not _integer(k):
        return invalid
    if not isinstance(cases, list) or not 1 <= len(cases) <= 100:
        return invalid
    fields = {"id", "required", "forbidden", "before", "after", "anchors_valid", "abstain"}
    rows, seen = [], set()
    for case in cases:
        if not isinstance(case, dict) or set(case) - fields:
            return invalid
        code, req, deny = case.get("id"), case.get("required"), case.get("forbidden")
        anchor, abstain = case.get("anchors_valid", True), case.get("abstain", False)
        if not _id(code) or code in seen or not _ids(req) or not _ids(deny):
            return invalid
        seen.add(code)
        if set(req) & set(deny) or type(abstain) is not bool or abstain == bool(req):
            return invalid
        if anchor is not None and type(anchor) is not bool:
            return invalid
        a, b = case.get("before"), case.get("after")
        if any(v is not None and not _ids(v) for v in (a, b)):
            return invalid
        a, b = (None if v is None else v[:int(k)] for v in (a, b))
        fail, pending = [], []
        if a is None or b is None:
            pending.append("missing_run")
        if anchor is None:
            pending.append("missing_anchor")
        if anchor is False:
            fail.append("invalid_anchor")

        def rank(items):
            return next((j for j, x in enumerate(items or [], 1) if x in req), None)

        old, new = rank(a), rank(b)
        if b is not None:
            if abstain and b:
                fail.append("abstention")
            if set(req) - set(b):
                fail.append("missing_required")
            if set(deny) & set(b):
                fail.append("forbidden")
            if a and (set(req) & set(a)) - set(b):
                fail.append("lost_evidence")
            if old and new and new > old:
                fail.append("rank_drop")
        rows.append(dict(number=len(rows)+1, decision="BLOCK" if fail else "HOLD" if pending else "PASS",
                         reasons=fail+pending, oldRank=old, newRank=new))
    decision = min((r["decision"] for r in rows), key=["BLOCK", "HOLD", "PASS"].index)
    reasons = list(dict.fromkeys(x for r in rows for x in r["reasons"]))
    return dict(version=1, decision=decision, reasons=reasons, rows=rows)
