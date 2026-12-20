// Compile evidence to standard Integrity v1 cases. No network, persistence or agent calls.
import { integrity, decision } from "./integrityV1.js";
import { diff } from "./knowledge.mjs";
const id = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,55}$/.test(v);
const shape = (o, fields) =>
  o &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).every((k) => fields.includes(k));
const iso = (s) =>
  typeof s === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString() === s.replace("Z", ".000Z");
const hold = () => ({
  schema: "memora.release.v1",
  decision: "HOLD",
  reasons: ["invalid_release"],
  rows: [],
});
export async function review(input, now = Date.now()) {
  if (input?.schema !== "memora.release.v1") return integrity(input);
  try {
    if (
      !shape(input, [
        "schema",
        "project",
        "baseline",
        "candidate",
        "checks",
        "k",
      ]) ||
      !id(input.project) ||
      !Array.isArray(input.checks) ||
      input.checks.length < 1 ||
      input.checks.length > 100
    )
      return hold();
    const { baseline, candidate, checks, k } = input;
    const delta = await diff(baseline, candidate);
    const prior = new Map(baseline.entries.map((e) => [e.id, e]));
    const active = new Map(candidate.entries.map((e) => [e.id, e]));
    const covered = new Set();
    const ranking = { version: 1, k, cases: [] },
      context = { version: 1, k: 100, cases: [] };
    const windows = [];
    for (const c of checks) {
      if (
        !shape(c, [
          "id",
          "rule",
          "agent",
          "digest",
          "before",
          "after",
          "context",
          "validFrom",
          "validUntil",
          "forbidden",
          "anchors_valid",
        ]) ||
        !id(c.id) ||
        !id(c.agent) ||
        !active.has(c.rule) ||
        !Array.isArray(c.forbidden)
      )
        return hold();
      const entry = active.get(c.rule),
        old = prior.get(c.rule);
      const deny = new Set(c.forbidden);
      if (old && old.source !== entry.source) deny.add(old.source);
      if (c.anchors_valid != null && typeof c.anchors_valid !== "boolean")
        return hold();
      const common = {
        id: c.id,
        required: [entry.source],
        forbidden: [...deny],
        anchors_valid: c.anchors_valid ?? null,
      };
      // A mismatched revision is not evidence for this candidate.
      const bound = c.digest === candidate.digest;
      // Rank the same rule across document revisions. Swap aliases in the
      // baseline projection only. The actual candidate list and the retired
      // source ban remain untouched. Preserve existing same-ID comparisons.
      let priorRanking = bound ? c.before : null;
      if (
        old &&
        old.source !== entry.source &&
        Array.isArray(priorRanking) &&
        priorRanking.includes(old.source)
      ) {
        priorRanking = priorRanking.map((source) =>
          source === old.source
            ? entry.source
            : source === entry.source
              ? old.source
              : source,
        );
      }
      ranking.cases.push({
        ...common,
        before: priorRanking,
        after: bound ? c.after : null,
      });
      context.cases.push({
        ...common,
        before: [],
        after: bound ? c.context : null,
      });
      const valid =
        iso(c.validFrom) &&
        (c.validUntil === null ||
          (iso(c.validUntil) && c.validUntil > c.validFrom));
      const reason = !bound
        ? "revision_mismatch"
        : !valid
          ? "unknown_validity"
          : now < Date.parse(c.validFrom)
            ? "not_effective"
            : c.validUntil && now >= Date.parse(c.validUntil)
              ? "expired"
              : null;
      windows.push(reason);
      covered.add(c.rule);
    }
    const a = integrity(ranking),
      b = integrity(context);
    if (!a.rows.length || !b.rows.length) return hold();
    const rows = a.rows.map((r, i) => {
      const reason = windows[i];
      return {
        number: i + 1,
        decision: decision([
          r.decision,
          b.rows[i].decision,
          !reason
            ? "PASS"
            : ["expired", "not_effective"].includes(reason)
              ? "BLOCK"
              : "HOLD",
        ]),
        oldRank: r.oldRank,
        newRank: r.newRank,
        reasons: [
          ...r.reasons,
          ...b.rows[i].reasons.map((x) => "context_" + x),
          ...(reason ? [reason] : []),
        ],
      };
    });
    const gaps = [...active.keys()].filter((x) => !covered.has(x)).length;
    const extra = [
      ...(gaps ? ["uncovered"] : []),
      ...(delta.removed.length ? ["removed_rule"] : []),
    ];
    return {
      schema: input.schema,
      decision: decision([
        ...rows.map((r) => r.decision),
        ...(extra.length ? ["HOLD"] : []),
      ]),
      reasons: [...new Set([...extra, ...rows.flatMap((r) => r.reasons)])],
      rows,
      changes: {
        added: delta.added.length,
        changed: delta.changed.length,
        removed: delta.removed.length,
        uncovered: gaps,
      },
    };
  } catch {
    return hold();
  }
}
