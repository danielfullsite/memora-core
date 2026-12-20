// Ordered receipts separate the percentage rule from the regression budget.
import { check } from "./checks.js";
import { traceDigest } from "./projects.js";

function expect(ok) {
  if (!ok) throw new TypeError("Inconsistent paired result");
}

function fields(value, allowed) {
  expect(value && typeof value === "object" && !Array.isArray(value));
  for (const name of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, name);
    expect(allowed.includes(name) && d.enumerable && Object.hasOwn(d, "value"));
  }
}

function annotate(number, before, after, critical, digest) {
  expect([before, after, critical].every((bit) => typeof bit === "boolean"));
  const change =
    before === after
      ? after
        ? "kept"
        : "existing"
      : before
        ? "regression"
        : "fix";
  const row = { number, before, after, change, critical };
  if (digest !== undefined) row.evidence = { sha256: digest };
  return row;
}

function build(cases, minAccuracy, maxRegressions) {
  const total = cases.length;
  expect(total > 0 && total <= 2000);
  expect(
    Number.isInteger(minAccuracy) && minAccuracy >= 0 && minAccuracy <= 100,
  );
  expect(
    Number.isInteger(maxRegressions) &&
      maxRegressions >= 0 &&
      maxRegressions <= total,
  );
  let baselineCorrect = 0,
    correct = 0,
    regressions = 0,
    fixes = 0,
    criticalFailures = 0;
  for (const c of cases) {
    baselineCorrect += Number(c.before);
    correct += Number(c.after);
    if (c.critical && !c.after) criticalFailures++;
    if (c.change === "regression") regressions++;
    if (c.change === "fix") fixes++;
  }
  const accuracyPassed = correct * 100 >= total * minAccuracy;
  const blocked =
    !accuracyPassed || regressions > maxRegressions || criticalFailures > 0;
  return {
    schema: "memora.paired.v1",
    status: blocked ? "FAIL" : "PASS",
    minAccuracy,
    maxRegressions,
    accuracyPassed,
    total,
    baselineCorrect,
    correct,
    regressions,
    fixes,
    criticalFailures,
    cases,
  };
}

const rows = (run) => (Array.isArray(run) ? run : run?.cases);
const success = (c) => c.actual === c.expected;

export function pairedReceipt(reference, candidate, policy = {}) {
  fields(policy, ["minAccuracy", "maxRegressions", "critical"]);
  const { minAccuracy = 0, maxRegressions = 0, critical = [] } = policy;
  const submitted = rows(candidate);
  const comparison = check(rows(reference), submitted, {
    minAccuracy,
    maxRegressions,
  });
  expect(Array.isArray(critical));
  const mask = new Set(critical);
  expect(mask.size === critical.length);
  for (const index of mask)
    expect(Number.isInteger(index) && index >= 0 && index < submitted.length);
  const cases = comparison.baseline.cases.map((c, i) =>
    annotate(
      i + 1,
      success(c),
      success(comparison.candidate.cases[i]),
      mask.has(i),
      traceDigest(submitted[i]),
    ),
  );
  const result = build(cases, minAccuracy, maxRegressions);
  expect(
    (result.status === "PASS") ===
      (comparison.passed && result.criticalFailures === 0),
  );
  return result;
}

// Normalize field order and reject mismatched arithmetic before signing.
export function validatePairedReceipt(input) {
  const list = Object.getOwnPropertyDescriptor(input, "cases")?.value;
  expect(Array.isArray(list) && list.length > 0 && list.length <= 2000);
  const cases = Array.from(list, (row, i) => {
    fields(row, [
      "number",
      "before",
      "after",
      "change",
      "critical",
      "evidence",
    ]);
    const c = annotate(
      i + 1,
      row.before,
      row.after,
      row.critical,
      traceDigest(row),
    );
    expect(row.number === c.number && row.change === c.change);
    return c;
  });
  const out = build(cases, input.minAccuracy, input.maxRegressions);
  const keys = Object.keys(out);
  fields(input, keys);
  expect(
    keys.every(
      (k) => Object.hasOwn(input, k) && (k === "cases" || out[k] === input[k]),
    ),
  );
  return out;
}

// Stability only describes a cohort. It never overrides a blocking decision.
export function stability(reference, candidates, k, policy = {}) {
  expect(
    Array.isArray(candidates) &&
      candidates.length >= 2 &&
      candidates.length <= 20,
  );
  const total = candidates.length;
  expect(Number.isInteger(k) && k >= 1 && k <= total);
  const runs = Array.from(
    candidates,
    (c) => pairedReceipt(reference, c, policy).cases,
  );
  return runs[0].map(({ number, critical }, index) => {
    const failures = runs.filter((cases) => !cases[index].after).length;
    return {
      number,
      failures,
      total,
      unstable: failures !== 0 && failures !== total,
      flagged: critical ? failures > 0 : failures >= k,
    };
  });
}
