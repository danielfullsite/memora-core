import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { nextVersion, seal } from "../src/knowledge.mjs";

const cli = fileURLToPath(new URL("../cli/attest.mjs", import.meta.url));
const sha = (value) => createHash("sha256").update(value).digest("hex");
const build = sha("release artifact");
const privateName = "confidential_returns";
const ttl = 15 * 60 * 1000;

function keys(type = "ed25519") {
  const { privateKey, publicKey } = generateKeyPairSync(
    type,
    type === "ec" ? { namedCurve: "prime256v1" } : {},
  );
  return {
    signer: {
      MEMORA_CI_SIGN_KEY: privateKey
        .export({ type: "pkcs8", format: "der" })
        .toString("base64"),
    },
    verifier: {
      MEMORA_CI_VERIFY_KEY: publicKey
        .export({ type: "spki", format: "der" })
        .toString("base64"),
    },
    publicKey,
    privateKey,
  };
}

async function setup(t) {
  const dir = mkdtempSync(resolve(tmpdir(), "memora-attest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pair = keys();
  const rule = "returns_window",
    source = "returns_current",
    previous = "returns_legacy";
  const project = privateName,
    agent = "customer_support",
    version = "build_7",
    id = "return_window";
  const value = "21_days";
  const baseline = await seal({
    revision: 1,
    parent: null,
    entries: [{ id: rule, source: previous, value: "42_days" }],
  });
  const candidate = await nextVersion(baseline, [{ id: rule, source, value }]);
  const registry = {
    schema: "memora.registry.v1",
    project,
    baselineDigest: baseline.digest,
    agents: [
      { agent, version, sources: [source], previousSources: [previous] },
    ],
    protections: [{ id, agent, rule, forbidden: [previous] }],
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
        agent,
        rule,
        digest: candidate.digest,
        forbidden: [previous],
        before: [previous],
        after: [source],
        context: [source],
        validFrom: "2020-01-01T00:00:00Z",
        validUntil: null,
        anchors_valid: true,
      },
    ],
  };
  const answers = {
    schema: "memora.answers.v1",
    project,
    build,
    digest: candidate.digest,
    observedAt: Date.now() - 1000,
    results: [{ id, agent, version, rule, source, value }],
  };
  const inputs = { registry, release, answers };
  const write = (name, data) =>
    writeFileSync(
      resolve(dir, name),
      typeof data === "string" || Buffer.isBuffer(data)
        ? data
        : JSON.stringify(data),
    );
  const invoke = (
    mode,
    expected,
    env = mode === "sign" ? pair.signer : pair.verifier,
    sha = build,
    inputsList = Object.keys(inputs),
  ) => {
    const result = spawnSync(
      process.execPath,
      [
        cli,
        mode,
        ...inputsList,
        sha,
        ...(mode === "verify" ? ["receipt"] : []),
      ],
      { cwd: dir, encoding: "utf8", env, timeout: 10000 },
    );
    assert.equal(result.stderr, "");
    assert.equal(
      result.status,
      { PASS: 0, BLOCK: 1, HOLD: 2 }[expected],
      result.stdout,
    );
    assert.doesNotMatch(
      result.stdout,
      /confidential_returns|customer_support|returns_current|returns_legacy|21_days|42_days/,
    );
    for (const secret of Object.values(env))
      if (secret.length > 25)
        assert.equal(result.stdout.includes(secret), false);
    const report = JSON.parse(result.stdout);
    assert.equal(report.decision, expected);
    if (expected !== "PASS" || mode === "verify") {
      assert.deepEqual(Object.keys(report).sort(), ["decision", "reasons"]);
      if (expected !== "PASS") assert.ok(report.reasons.length);
    }
    return report;
  };
  for (const [name, data] of Object.entries(inputs)) write(name, data);
  return { dir, pair, inputs, write, invoke };
}

test("a trusted runner signs only redacted fields, binding all three byte digests, artifact and observation", async (t) => {
  const { dir, pair, inputs, write, invoke } = await setup(t);
  const receipt = invoke("sign", "PASS");
  assert.deepEqual(readdirSync(dir).sort(), ["answers", "registry", "release"]);
  const { signature, ...payload } = receipt;
  assert.equal(payload.schema, "memora.ci.attestation.v1");
  assert.equal(payload.build, build);
  for (const name of Object.keys(inputs))
    assert.equal(
      payload[name + "Sha256"],
      sha(readFileSync(resolve(dir, name))),
    );
  assert.equal(payload.observedAt, inputs.answers.observedAt);
  assert.ok(
    payload.observedAt <= payload.issuedAt && payload.issuedAt <= Date.now(),
  );
  assert.equal(payload.expiresAt, payload.observedAt + ttl);
  const bytes = Buffer.from(payload.schema + "\0" + JSON.stringify(payload));
  assert.ok(
    verify(null, bytes, pair.publicKey, Buffer.from(signature, "base64")),
  );
  write("receipt", receipt);
  assert.deepEqual(invoke("verify", "PASS"), { decision: "PASS", reasons: [] });
  assert.equal(
    readFileSync(resolve(dir, "receipt"), "utf8"),
    JSON.stringify(receipt),
  );
  for (const [name, data] of Object.entries(inputs)) {
    write(name, JSON.stringify(data) + "\n");
    invoke("verify", "HOLD");
    write(name, data);
  }
  invoke("verify", "HOLD", pair.verifier, sha("other artifact"));
});

test("a valid signature cannot be replaced, extended, or reused for another domain", async (t) => {
  const { pair, invoke, write } = await setup(t);
  const receipt = invoke("sign", "PASS");
  const { signature, ...payload } = receipt;
  const resign = (fields, domain = payload.schema) => ({
    ...fields,
    signature: sign(
      null,
      Buffer.from(domain + "\0" + JSON.stringify(fields)),
      pair.privateKey,
    ).toString("base64"),
  });
  for (const altered of [
    { ...receipt, signature: signature.slice(1) },
    { ...receipt, signature: signature + " " },
    { ...receipt, extra: true },
    { ...receipt, schema: "memora.staging.v1" },
    { ...receipt, decision: "BLOCK" },
    { ...receipt, issuedAt: receipt.issuedAt - 1 },
    resign(payload, "memora.staging.v1"),
    resign({ ...payload, expiresAt: receipt.expiresAt + 1 }),
    resign({ ...payload, issuedAt: receipt.observedAt - 1 }),
    resign({ ...payload, issuedAt: Date.now() + 60000 }),
  ]) {
    write("receipt", altered);
    invoke("verify", "HOLD");
  }
  write("receipt", receipt);
  invoke("verify", "HOLD", keys().verifier);
});

test("hold without a correct protected Ed25519 key for the selected role", async (t) => {
  const { pair, invoke, write } = await setup(t);
  write("receipt", invoke("sign", "PASS"));
  const ec = keys("ec");
  for (const env of [
    {},
    pair.verifier,
    ec.signer,
    { MEMORA_CI_SIGN_KEY: privateName },
  ])
    invoke("sign", "HOLD", env);
  for (const env of [
    {},
    pair.signer,
    ec.verifier,
    { MEMORA_CI_VERIFY_KEY: privateName },
  ])
    invoke("verify", "HOLD", env);
});

test("sign and verify both recompute policy violations, changed answers and missing evidence", async (t) => {
  const { inputs, invoke, write } = await setup(t);
  write("receipt", invoke("sign", "PASS"));
  for (const [file, decision, mutate] of [
    ["release", "BLOCK", (d) => d.checks[0].context.push("returns_legacy")],
    [
      "answers",
      "BLOCK",
      (d) => {
        d.results[0].value = "42_days";
      },
    ],
    [
      "answers",
      "HOLD",
      (d) => {
        d.results = [];
      },
    ],
    [
      "answers",
      "HOLD",
      (d) => {
        d.observedAt = Date.now() - ttl;
      },
    ],
    [
      "answers",
      "HOLD",
      (d) => {
        d.observedAt = Date.now() + 60000;
      },
    ],
    [
      "registry",
      "HOLD",
      (d) => {
        d.baselineDigest = sha("another authority");
      },
    ],
  ]) {
    const edited = structuredClone(inputs[file]);
    mutate(edited);
    write(file, edited);
    for (const method of ["sign", "verify"]) invoke(method, decision);
    write(file, inputs[file]);
  }
});

test("receipt expiry never outlives the policy", async (t) => {
  const { inputs, invoke, write } = await setup(t);
  const deadline = new Date(Date.now() + 120000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  inputs.release.checks[0].validUntil = deadline;
  write("release", inputs.release);
  const receipt = invoke("sign", "PASS");
  assert.equal(receipt.expiresAt, Date.parse(deadline));
  write("receipt", receipt);
  invoke("verify", "PASS");
});

test("all files are bounded to 1 MiB and malformed data or usage holds without leaking input", async (t) => {
  const { inputs, invoke, write, pair } = await setup(t);
  invoke("sign", "HOLD", pair.signer, "A".repeat(64));
  invoke("sign", "HOLD", pair.signer, build, []);
  invoke("verify", "HOLD"); // receipt absent
  for (const name of Object.keys(inputs)) {
    const padded = JSON.stringify(inputs[name]).padEnd(1024 * 1024);
    write(name, padded + " ");
    invoke("sign", "HOLD");
    write(name, padded);
    invoke("sign", "PASS");
    write(name, inputs[name]);
  }
  const receipt = invoke("sign", "PASS");
  write("receipt", JSON.stringify(receipt).padEnd(1024 * 1024 + 1));
  invoke("verify", "HOLD");
  for (const bad of ["", privateName + " {", Buffer.from([255, 254])]) {
    write("answers", bad);
    invoke("sign", "HOLD");
  }
});
