#!/usr/bin/env node
// Node 22+. check and check-scoped emit a public report. Keep plan, explain and protect output
// private, as they contain project aliases. This CLI never writes input files.
import { readEvidence } from "./read-evidence.mjs";
const input = async (path) => (await readEvidence(path)).data;
const hold = (reason) => [2, { decision: "HOLD", reasons: [reason], rows: [] }];
// Only join verified ordinals with the same in-memory inputs. Never echo
// arbitrary fields or an observation that failed its identity checks.
async function explain([registry, release, answers], report) {
  if (!report.rows.length) return report;
  const { changePlan } = await import("../src/changePlan.mjs");
  const plan = await changePlan(release.baseline, release.candidate, registry);
  const details = report.rows.map((row) => {
    const { agent, rule, id } = release.checks[row.number - 1];
    const expected = release.candidate.entries.find((e) => e.id === rule);
    const observed =
      row.answer === "HOLD" ? null : answers.results.find((r) => r.id === id);
    return {
      ...row,
      id,
      agent,
      rule,
      expected: { source: expected.source, value: expected.value },
      observed: observed
        ? {
            source: observed.source,
            value: observed.value,
            version: observed.version,
          }
        : null,
    };
  });
  return {
    ...report,
    private: true,
    delta: plan.changes,
    missing: report.coverage.missing.map((n) => plan.required[n - 1]),
    rows: details,
  };
}

async function run([command, ...args]) {
  if (command === "plan" && args.length === 3) {
    const { changePlan } = await import("../src/changePlan.mjs");
    const [registry, baseline, candidate] = await Promise.all(args.map(input));
    const plan = await changePlan(baseline, candidate, registry);
    return [plan.reasons.length ? 2 : 0, plan];
  }

  if (
    !["check", "check-scoped", "explain", "protect"].includes(command) ||
    args.length !== 4 ||
    !/^[0-9a-f]{64}$/.test(args[3])
  )
    return hold("invalid_input");

  const { assessChange, assessScopedChange, proposeProtections } =
    await import("../src/publication.mjs");
  const data = await Promise.all(args.slice(0, 3).map(input));
  const now = Date.now();
  const evaluate = command === "check-scoped" ? assessScopedChange : assessChange;
  const report = await evaluate(...data, args[3], now);
  if (command === "check" || command === "check-scoped" || command === "explain") {
    const code = { PASS: 0, BLOCK: 1, HOLD: 2 }[report.decision];
    if (!Number.isInteger(code)) return hold("invalid_input");
    return [code, command === "explain" ? await explain(data, report) : report];
  }

  // Only a verified failure can become a regression protection. A successful
  // proposal is a new registry for human review, never permission to publish.
  if (report.decision === "BLOCK") {
    const proposal = await proposeProtections(...data, args[3], now);
    if (proposal) return [0, proposal];
    return [1, report];
  }
  return report.decision === "HOLD" ? [2, report] : hold("no_proposal");
}

process.stdout.on("error", () => {
  process.exitCode = 2;
});
try {
  const [code, result] = await run(process.argv.slice(2));
  process.exitCode = code;
  process.stdout.write(JSON.stringify(result) + "\n");
} catch {
  process.exitCode = 2;
  process.stdout.write(JSON.stringify(hold("invalid_input")[1]) + "\n");
}
