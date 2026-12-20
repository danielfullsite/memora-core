import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assessRun, check, integrity, pairedReceipt, parseGateProject,
  stability, summarize, validatePairedReceipt,
} from "memora-core";
import { signReceipt, verifyReceipt } from "memora-core/receipt";
import { seal, nextVersion, diff } from "memora-core/knowledge";
import { changePlan } from "memora-core/change-plan";

const row = (i, actual) => ({ question: "item" + i, expected: "a", actual });
const baseline = [row(1, "a"), row(2, "b"), row(3, "b")];
const candidate = [row(1, "c"), row(2, "a"), row(3, "a")];
const data = {
  format: "memora-project", version: 2,
  project: {
    id: "11111111-1111-4111-8111-111111111111", name: "reference", baseline: 0,
    runs: [{ label: "first", cases: baseline }],
    critical: [0], minAccuracy: 60, maxRegressions: 1,
  },
};
const parse = (v) => parseGateProject(JSON.stringify(v));

test("a rising average cannot cancel a regression", () => {
  const report = summarize(check(baseline, candidate, { minAccuracy: 60 }));
  assert.equal(report.passed, false);
  assert.equal(report.regressions, 1);
  assert.equal(report.fixes, 2);
  assert.ok(report.delta > 0);
  assert.ok(!JSON.stringify(report).includes("item1"));
});

test("version 2 requires exactly one baseline and preserves critical cases", () => {
  const project = parse(data);
  const outcome = assessRun(project, candidate);
  assert.equal(outcome.criticalFailures, 1);
  assert.equal(outcome.passed, false);
  assert.equal(assessRun({ ...project, critical: [] }, candidate).passed, true);
  assert.throws(() => parse({ ...data, version: 1 }));
  const second = { label: "next", cases: candidate };
  const multi = { ...data, project: { ...data.project, runs: [...project.runs, second] } };
  assert.throws(() => parse(multi));
  assert.equal(parse({ ...multi, version: 1 }).runs.length, 2);
});

for (const [reason, patch] of Object.entries({
  "baseline index": { baseline: 1 }, "duplicate critical": { critical: [0, 0] },
  "range": { critical: [3] }, "accuracy": { minAccuracy: 101 },
  "fractional budget": { maxRegressions: 0.5 }, "empty runs": { runs: [] },
})) {
  test("invalid project / " + reason, () => {
    assert.throws(() => parse({ ...data, project: { ...data.project, ...patch } }));
  });
}

for (const [reason, rows] of Object.entries({
  "order": [...candidate].reverse(), "incomplete": candidate.slice(0, 1),
  "changed label": candidate.map((r) => ({ ...r, expected: null })),
  "missing observation": candidate.map(({ actual, ...other }) => other),
  "duplicate": [candidate[0], candidate[0], candidate[2]],
})) {
  test("invalid pairing / " + reason, () => assert.throws(() => check(baseline, rows)));
}

test("a critical miss persists with an unchanged wrong answer", () => {
  const report = pairedReceipt(baseline, baseline, { critical: [2] });
  assert.equal(report.status, "FAIL");
  assert.equal(report.regressions, 0);
  assert.equal(report.cases[2].change, "existing");
});

test("signatures cover the digest and are bound to a trusted signer", () => {
  const rows = structuredClone(candidate);
  rows[0].evidence = { sha256: "a".repeat(64) };
  const body = pairedReceipt(baseline, rows, { minAccuracy: 60 });
  assert.equal(body.accuracyPassed, true);
  assert.equal(body.status, "FAIL");
  assert.deepEqual(body.cases.map(c => c.change), ["regression", "fix", "fix"]);
  assert.equal(verifyReceipt(body).signatureStatus, "unsigned");
  const signer = generateKeyPairSync("ed25519");
  const signed = signReceipt(body, signer.privateKey);
  assert.equal(verifyReceipt(signed, signer.publicKey).signatureStatus, "verified");
  assert.throws(() => verifyReceipt(signed, generateKeyPairSync("ed25519").publicKey));
  signed.payload.cases[0].evidence.sha256 = "b".repeat(64);
  assert.throws(() => verifyReceipt(signed, signer.publicKey));
  assert.throws(() => validatePairedReceipt({ ...body, regressions: 0 }));
});

for (const evidence of [null, {}, { sha256: "short" }, { sha256: "a".repeat(64), raw: "text" }]) {
  test("reject unsafe evidence / " + JSON.stringify(evidence), () => {
    const rows = structuredClone(candidate);
    rows[1].evidence = evidence;
    assert.throws(() => pairedReceipt(baseline, rows));
    assert.throws(() => assessRun(parse(data), rows));
  });
}

test("a critical miss overrides the stability threshold", () => {
  const rows = stability(baseline, [baseline, candidate], 2, { critical: [0] });
  assert.deepEqual(rows.map(r => r.flagged), [true, false, false]);
  assert.ok(rows.every(r => r.unstable));
});

for (const [name, patch, expected] of [
  ["steady", {}, "PASS"], ["absent run", { after: null }, "HOLD"],
  ["missing anchor", { anchors_valid: null }, "HOLD"],
  ["invalid anchor", { anchors_valid: false }, "BLOCK"],
  ["regression", { after: [] }, "BLOCK"],
  ["forbidden source", { after: ["v2", "v1"] }, "BLOCK"],
  ["rank drop", { after: ["other", "v2"] }, "BLOCK"],
  ["conflicting labels", { forbidden: ["v2"] }, "HOLD"],
  ["invalid field", { detail: true }, "HOLD"],
  ["abstention", { before: [], after: [], abstain: true, required: [] }, "PASS"],
  ["unexpected answer", { after: ["other"], abstain: true, required: [] }, "BLOCK"],
]) {
  test("integrity / " + name, () => {
    const entry = { id: "case1", required: ["v2"], forbidden: ["v1"], before: ["v2"], after: ["v2"], ...patch };
    const r = integrity({ version: 1, k: 2, cases: [entry] });
    assert.equal(r.decision, expected);
    assert.ok(!JSON.stringify(r).includes("case1"));
  });
}

test("lineage must match and both the old and new readers require coverage", async () => {
  const first = await seal({ revision: 1, parent: null, entries: [{ id: "r", source: "s1", value: "a" }] });
  const second = await nextVersion(first, [{ id: "r", source: "s2", value: "b" }]);
  assert.deepEqual((await diff(first, second)).changed, ["r"]);
  await assert.rejects(diff(first, { ...second, parent: "f".repeat(64) }));
  const registry = {
    schema: "memora.registry.v1", project: "p", baselineDigest: first.digest,
    agents: ["one", "two"].map((agent, i) => ({
      agent, version: "v", sources: i ? ["s2"] : [], previousSources: i ? [] : ["s1"],
    })), protections: [],
  };
  const plan = await changePlan(first, second, registry);
  assert.deepEqual(plan.required.map(r => r.agent), ["one", "two"]);
  assert.ok(plan.reasons.includes("unlinked_source"));
  assert.ok(plan.required.every(r => r.forbidden.includes("s1")));
});

test("CLI summaries stay local and aggregate only", t => {
  const cwd = mkdtempSync(join(tmpdir(), "paired-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../cli/core.mjs", import.meta.url));
  for (const [name, doc] of Object.entries({ baseline, candidate, data }))
    writeFileSync(join(cwd, name + ".json"), JSON.stringify(doc));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", env: { GITHUB_OUTPUT: "results", GITHUB_STEP_SUMMARY: "summary" },
  });
  const gate = run("--project", "data.json", "candidate.json", "--github", "--json");
  assert.equal(gate.status, 1);
  assert.equal(JSON.parse(gate.stdout).criticalFailures, 1);
  assert.equal(run("baseline.json", "candidate.json", "--github-summary").status, 1);
  const summary = readFileSync(join(cwd, "summary"), "utf8");
  assert.match(summary, /FAIL/);
  assert.doesNotMatch(summary, /item1|\]\(/);
  assert.equal(run("--project", "data.json", "absent.json").status, 2);
  assert.equal(run("baseline.json", "baseline.json").status, 0);
});
