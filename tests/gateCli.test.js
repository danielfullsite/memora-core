import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { seal, nextVersion } from "../src/knowledge.mjs";

const entry = fileURLToPath(new URL("../cli/gate.mjs", import.meta.url));
const build = "a".repeat(64);
const privateFields = /private_|secret_file|[0-9a-f]{64}|memora-gate-/;

function files(t) {
  const dir = mkdtempSync(join(tmpdir(), "memora-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, data) => {
    const path = join(dir, name);
    writeFileSync(path, Buffer.isBuffer(data) ? data : JSON.stringify(data));
    return path;
  };
  const run = (expected, ...args) => {
    const child = spawnSync(process.execPath, [entry, ...args], {
      cwd: dir,
      timeout: 10000,
      encoding: "utf8",
    });
    assert.ifError(child.error);
    assert.equal(child.stderr, "");
    assert.equal(child.status, expected, child.stdout);
    assert.equal(child.stdout.trim().split("\n").length, 1);
    if (args[0] === "check" || (args[0] === "protect" && expected !== 0))
      assert.doesNotMatch(child.stdout, privateFields);
    return JSON.parse(child.stdout);
  };
  return { dir, save, run };
}

async function fixture(t) {
  const fs = files(t);
  const project = "private_shop",
    agent = "private_agent",
    rule = "private_returns";
  const version = "private_v2",
    id = "private_check";
  const old = "private_prior",
    source = "private_current",
    value = "private_30";
  const baseline = await seal({
    revision: 1,
    parent: null,
    entries: [{ id: rule, source: old, value: "private_15" }],
  });
  const candidate = await nextVersion(baseline, [{ id: rule, source, value }]);
  const registry = {
    schema: "memora.registry.v1",
    project,
    baselineDigest: baseline.digest,
    agents: [{ agent, version, sources: [source], previousSources: [old] }],
    protections: [],
  };
  const release = {
    schema: "memora.release.v1",
    project,
    baseline,
    candidate,
    k: 2,
    checks: [
      {
        id,
        rule,
        agent,
        digest: candidate.digest,
        validFrom: "2020-01-01T00:00:00Z",
        validUntil: null,
        anchors_valid: true,
        forbidden: [old],
        before: [old],
        after: [source],
        context: [source],
      },
    ],
  };
  const answers = {
    schema: "memora.answers.v1",
    project,
    build,
    digest: candidate.digest,
    observedAt: Date.now(),
    results: [{ id, agent, version, rule, source, value }],
  };
  const args = (sha = build) => [
    fs.save("registry.json", registry),
    fs.save("release.json", release),
    fs.save("answers.json", answers),
    sha,
  ];
  return { ...fs, registry, release, answers, args };
}

test("plan returns private aliases and keeps the impact list when a link is missing", async (t) => {
  const { save, run, release, registry } = await fixture(t);
  const plan = (code) =>
    run(
      code,
      "plan",
      save("registry.json", registry),
      save("baseline.json", release.baseline),
      save("candidate.json", release.candidate),
    );
  const ok = plan(0);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.required[0].agent, "private_agent");
  assert.equal(ok.changes[0].after.value, "private_30");
  registry.agents[0].sources = ["private_unrelated"];
  const gap = plan(2);
  assert.ok(gap.reasons.length);
  assert.deepEqual(gap.changes, ok.changes);
});

test("check emits JSON with redacted decisions, fails closed on stale build or missing evidence", async (t) => {
  const { run, args, answers } = await fixture(t);
  const pass = run(0, "check", ...args());
  assert.equal(pass.decision, "PASS");
  assert.deepEqual(pass.reasons, []);
  assert.ok(pass.rows.length);
  assert.equal(pass.coverage.passed, 1);
  assert.equal(run(2, "check", ...args("b".repeat(64))).decision, "HOLD");
  answers.results[0].value = "private_mistake";
  const fail = run(1, "check", ...args());
  assert.equal(fail.decision, "BLOCK");
  assert.ok(fail.reasons.length);
  answers.results = [];
  assert.equal(run(2, "check", ...args()).decision, "HOLD");
});

test("protect proposes only for a verified failure and leaves the input files untouched", async (t) => {
  const { run, args, answers, dir, registry } = await fixture(t);
  assert.equal(run(2, "protect", ...args()).decision, "HOLD");
  answers.results[0].value = "private_mistake";
  assert.equal(run(2, "protect", ...args("b".repeat(64))).decision, "HOLD");
  const command = args();
  const contents = () =>
    Object.fromEntries(
      readdirSync(dir).map((name) => [
        name,
        readFileSync(join(dir, name), "utf8"),
      ]),
    );
  const before = contents();
  const proposal = run(0, "protect", ...command);
  assert.deepEqual(contents(), before);
  assert.equal(proposal.schema, registry.schema);
  assert.equal(proposal.project, registry.project);
  assert.equal(proposal.protections.length, 1);
  assert.equal(proposal.protections[0].id, "private_check");
  assert.equal(proposal.protections[0].rule, "private_returns");
  assert.deepEqual(proposal.protections[0].forbidden, ["private_prior"]);
  registry.protections = proposal.protections;
  // A repeat failure stays blocked, without reprinting an unchanged registry.
  const unchanged = run(1, "protect", ...args());
  assert.equal(unchanged.decision, "BLOCK");
  assert.ok(unchanged.reasons.length);
});

test("invalid commands, missing files, symlinks, over-limit and malformed input never disclose diagnostics", (t) => {
  const { dir, run, save } = files(t);
  const file = save("registry.json", {});
  const link = join(dir, "secret_file.link");
  if (process.platform !== "win32") symlinkSync(file, link);
  const huge = Buffer.alloc(1024 * 1024 + 1, 32);
  huge.write("{}");
  for (const args of [
    ["secret_file"],
    ["plan"],
    ["check", file, file, file, "BAD_BUILD"],
    ["protect", file, file, file, build, "extra"],
    ...[
      dir,
      link,
      join(dir, "secret_file.missing"),
      save("secret_file.large", huge),
      save("secret_file.bad", Buffer.from('{"private_token":')),
      save("secret_file.utf8", Buffer.from([34, 255, 34])),
    ].map((bad) => ["plan", bad, file, file]),
  ]) {
    const held = run(2, ...args);
    assert.equal(held.decision, "HOLD");
    assert.deepEqual(held.reasons, ["invalid_input"]);
    assert.doesNotMatch(JSON.stringify(held), privateFields);
  }
});

test("private explanation joins aliases to the exact issue, hiding unbound or malformed observations", async (t) => {
  const { answers, args, run, registry } = await fixture(t);
  answers.results[0].value = "private_mistake";
  const local = run(1, "explain", ...args());
  assert.equal(local.private, true);
  assert.equal(local.delta[0].kind, "changed");
  assert.equal(local.rows[0].observed.value, "private_mistake");
  assert.equal(local.rows[0].expected.value, "private_30");
  assert.equal(local.rows[0].agent, registry.agents[0].agent);
  answers.results[0].comment = "do_not_echo";
  const invalid = run(2, "explain", ...args());
  assert.equal(invalid.rows[0].observed, null);
  assert.doesNotMatch(JSON.stringify(invalid), /do_not_echo|private_mistake/);
  delete answers.results[0].comment;
  answers.results[0].value = "private_30";
  registry.protections = [
    {
      id: "pinned",
      agent: registry.agents[0].agent,
      rule: "private_returns",
      forbidden: [],
    },
  ];
  const gap = run(2, "explain", ...args());
  assert.equal(gap.missing[0].id, "pinned");
});

test("scope detects a foreign sheet even with a correct answer, then verifies repair", async (t) => {
  const { run, args, release } = await fixture(t);
  const c = release.checks[0];
  const foreign = "private_other_merchant";
  c.context.push(foreign);
  assert.equal(run(0, "check", ...args()).decision, "PASS");
  const blocked = run(1, "check-scoped", ...args());
  assert.deepEqual(blocked.reasons, ["context_out_of_scope"]);
  assert.deepEqual(blocked.coverage.unresolved, [1]);
  assert.equal(blocked.coverage.passed, 0);
  assert.doesNotMatch(JSON.stringify(blocked), privateFields);
  c.context.pop();
  c.after.push(foreign);
  assert.deepEqual(run(1, "check-scoped", ...args()).reasons, ["ranking_out_of_scope"]);
  release.k = 1;
  assert.equal(run(0, "check-scoped", ...args()).decision, "PASS");
  c.context.push(foreign);
  assert.equal(run(1, "check-scoped", ...args()).decision, "BLOCK");
  c.context.pop();
  c.after.pop();
  assert.equal(run(0, "check-scoped", ...args()).decision, "PASS");
  c.context = null;
  assert.equal(run(2, "check-scoped", ...args()).decision, "HOLD");
});

test("scope matrix covers both channels at each cutoff from 1 through 100", async (t) => {
  const { assessScopedChange } = await import("../src/index.js");
  const { registry, release, answers } = await fixture(t);
  const c = release.checks[0];
  for (let k = 1; k <= 100; k++) {
    release.k = k;
    for (const key of ["after", "context"]) {
      const saved = c[key];
      c[key] = [...Array(k - 1).fill(saved[0]), "private_foreign"];
      const result = await assessScopedChange(registry, release, answers, build);
      assert.equal(result.decision, "BLOCK");
      assert.ok(result.reasons.includes(key === "after" ? "ranking_out_of_scope" : "context_out_of_scope"));
      assert.doesNotMatch(JSON.stringify(result), privateFields);
      c[key] = saved;
    }
  }
});

test("post-index history retains failure, refuses overwrite and records the fix", async (t) => {
  const { dir, args, release } = await fixture(t);
  const script = fileURLToPath(new URL("../examples/after-reindex.mjs", import.meta.url));
  function replay(file, code) {
    const p = spawnSync(process.execPath, [script, ...args(), file], {
      cwd: dir, timeout: 10000, encoding: "utf8",
    });
    assert.equal(p.status, code);
    assert.equal(p.stderr, "");
    assert.doesNotMatch(p.stdout, privateFields);
    return JSON.parse(p.stdout).decision;
  }
  release.checks[0].context.push("private_other");
  assert.equal(replay("first.json", 1), "BLOCK");
  release.checks[0].context.pop();
  assert.equal(replay("first.json", 2), "HOLD");
  assert.equal(replay("second.json", 0), "PASS");
  for (const [name, expected] of [["first", "BLOCK"], ["second", "PASS"]]) {
    const raw = readFileSync(join(dir, name + ".json"), "utf8");
    assert.doesNotMatch(raw, /private_/);
    assert.equal(JSON.parse(raw).report.decision, expected);
  }
});

test("post-index delivery persists counts and fails closed on retries, conflicts and outages", async t => {
  const { record } = await import("../integrations/history/record.mjs");
  const { release, args } = await fixture(t);
  const env = { MEMORA_URL: "https://test.supabase.co", MEMORA_PUBLIC_KEY: "test", MEMORA_USER_TOKEN: "user" };
  const rows = new Map();
  const request = async (url, options) => {
    if (options.method === "GET") {
      const id = new URL(url).searchParams.get("event_id").slice(3);
      return Response.json([rows.get(id)]);
    }
    const row = JSON.parse(options.body);
    if (rows.has(row.event_id)) return new Response(null, {status:409});
    rows.set(row.event_id, row);
    return new Response(null, {status:201});
  };
  const run = (id, send = request) => record([...args(), id.repeat(8) + "-0000-4000-8000-000000000000"], env, send);
  release.checks[0].context.push("foreign");
  assert.equal((await run("a")).decision, "BLOCK");
  assert.equal((await run("a")).reasons[0], "already_recorded");
  release.checks[0].context.pop();
  assert.equal((await run("a")).reasons[0], "event_conflict");
  assert.equal((await run("b")).decision, "PASS");
  assert.equal((await run("b")).decision, "HOLD");
  assert.equal((await run("c", async () => new Response(null,{status:503}))).decision, "HOLD");
  assert.deepEqual([...rows.values()].map(r => r.blocked), [1,0]);
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /foreign|private_current|private_agent/);
});

test("index job stops on failure and replays only after readiness without history credentials", async t => {
  const { dir } = files(t);
  const job = fileURLToPath(new URL("../integrations/history/on-reindex.sh", import.meta.url));
  const marker = join(dir, "events");
  const run = index => spawnSync("sh", [job, "unused", build, "00000000-0000-4000-8000-000000000000", index, join(dir,"replay")],
    { cwd: dir, env: { PATH: process.env.PATH, MEMORA_USER_TOKEN:"private_token" }, encoding: "utf8" });
  writeFileSync(join(dir,"index"), '#!/bin/sh\necho ready >> events\n', {mode:0o700});
  writeFileSync(join(dir,"replay"), '#!/bin/sh\n[ -z "$MEMORA_USER_TOKEN" ] && [ -d "$3" ] && echo replay >> events\n', {mode:0o700});
  assert.equal(run("/bin/false").status, 2);
  assert.ok(!readdirSync(dir).includes("events"));
  const result = run(join(dir,"index"));
  assert.equal(result.status, 2); // adapter deliberately omitted evidence
  assert.equal(JSON.parse(result.stdout).decision, "HOLD");
  assert.equal(readFileSync(marker, "utf8"), "ready\nreplay\n");
});
