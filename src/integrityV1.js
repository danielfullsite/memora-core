// SPDX-License-Identifier: Apache-2.0
// Memora Integrity v1. Outputs contain ordinals and reasons, never submitted IDs.
export function decision(states) {
  if (states.includes("BLOCK")) return "BLOCK";
  return states.length && states.every((s) => s === "PASS") ? "PASS" : "HOLD";
}
const record = (o, keys) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).every((k) => keys.includes(k));
const id = (x) => typeof x === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(x);
const list = (x) =>
  Array.isArray(x) && x.length <= 100 && Array.from(x).every(id);
const missing = () => ({
  version: 1,
  decision: "HOLD",
  reasons: ["invalid_contract"],
  rows: [],
});
export function integrity(input) {
  if (
    !record(input, ["version", "k", "cases"]) ||
    input.version !== 1 ||
    !Number.isInteger(input.k) ||
    input.k < 1 ||
    input.k > 100 ||
    !Array.isArray(input.cases) ||
    !input.cases.length ||
    input.cases.length > 100
  )
    return missing();
  const seen = new Set(),
    rows = [];
  for (const c of input.cases) {
    if (
      !record(c, [
        "id",
        "required",
        "forbidden",
        "before",
        "after",
        "anchors_valid",
        "abstain",
      ]) ||
      !id(c.id) ||
      seen.has(c.id) ||
      !list(c.required) ||
      !list(c.forbidden) ||
      c.required.some((x) => c.forbidden.includes(x)) ||
      ("abstain" in c && typeof c.abstain !== "boolean") ||
      Boolean(c.abstain) === Boolean(c.required.length) ||
      ("anchors_valid" in c &&
        c.anchors_valid !== null &&
        typeof c.anchors_valid !== "boolean")
    )
      return missing();
    seen.add(c.id);
    for (const v of [c.before, c.after])
      if (v != null && !list(v)) return missing();
    const a = c.before?.slice(0, input.k),
      b = c.after?.slice(0, input.k);
    const fail = [],
      incomplete = [];
    if (!a || !b) incomplete.push("missing_run");
    if (c.anchors_valid === null) incomplete.push("missing_anchor");
    if (c.anchors_valid === false) fail.push("invalid_anchor");
    const rank = (v) => v?.findIndex((x) => c.required.includes(x)) + 1 || null;
    const oldRank = rank(a),
      newRank = rank(b);
    if (b) {
      if (c.abstain && b.length) fail.push("abstention");
      if (c.required.some((x) => !b.includes(x))) fail.push("missing_required");
      if (c.forbidden.some((x) => b.includes(x))) fail.push("forbidden");
      if (a && c.required.some((x) => a.includes(x) && !b.includes(x)))
        fail.push("lost_evidence");
      if (oldRank && newRank && newRank > oldRank) fail.push("rank_drop");
    }
    rows.push({
      number: rows.length + 1,
      decision: fail.length ? "BLOCK" : incomplete.length ? "HOLD" : "PASS",
      reasons: [...fail, ...incomplete],
      oldRank,
      newRank,
    });
  }
  return {
    version: 1,
    decision: decision(rows.map((x) => x.decision)),
    reasons: [...new Set(rows.flatMap((x) => x.reasons))],
    rows,
  };
}
