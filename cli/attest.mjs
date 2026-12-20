#!/usr/bin/env node
// node cli/attest.mjs sign   REGISTRY.json RELEASE.json ANSWERS.json BUILD_SHA
// node cli/attest.mjs verify REGISTRY.json RELEASE.json ANSWERS.json BUILD_SHA RECEIPT.json
//
// Run pinned code on protected runners with a trusted clock, approved registry,
// independently collected evidence and the SHA-256 of the actual artifact.
// Never give the signing key to candidate code. Pin the verifier's public key
// independently. A receipt authenticates a specific review, not the collector
// or a provider's identity. Only a successful verify can authorize that build.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { readEvidence } from "./read-evidence.mjs";
import { assessChange, ANSWER_WINDOW_MS } from "../src/publication.mjs";

const schema = "memora.ci.attestation.v1";

const hold = (reason) => ({ decision: "HOLD", reasons: [reason] });

async function load(path) {
  const { bytes, data } = await readEvidence(path);
  return { hash: createHash("sha256").update(bytes).digest("hex"), data };
}

function base64(value) {
  if (typeof value !== "string" || !value || value.length > 4096) throw Error();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw Error();
  return bytes;
}

function trustedKey(signing) {
  const key = signing
    ? createPrivateKey({
        key: base64(process.env.MEMORA_CI_SIGN_KEY),
        type: "pkcs8",
        format: "der",
      })
    : createPublicKey({
        key: base64(process.env.MEMORA_CI_VERIFY_KEY),
        type: "spki",
        format: "der",
      });
  if (key.asymmetricKeyType !== "ed25519") throw Error();
  return key;
}

async function run(args) {
  const [mode, registryFile, releaseFile, answersFile, build, receiptFile] =
    args;
  const signing = mode === "sign";
  if ((!signing && mode !== "verify") || args.length !== (signing ? 5 : 6))
    return hold("invalid_arguments");
  if (!/^[0-9a-f]{64}$/.test(build)) return hold("invalid_build");

  const registry = await load(registryFile);
  const release = await load(releaseFile);
  const answers = await load(answersFile);
  const result = await assessChange(
    registry.data,
    release.data,
    answers.data,
    build,
  );
  if (result.decision !== "PASS") {
    // Only the common engine's reason codes are safe to export here.
    return {
      decision: result.decision === "BLOCK" ? "BLOCK" : "HOLD",
      reasons: result.reasons?.length
        ? result.reasons
        : ["assessment_incomplete"],
    };
  }

  const receipt = signing ? null : (await load(receiptFile)).data;
  const now = Date.now();
  const observedAt = answers.data.observedAt;
  const issuedAt = signing ? now : receipt?.issuedAt;
  const expiresAt = Math.min(
    observedAt + ANSWER_WINDOW_MS,
    ...release.data.checks
      .filter((c) => c.validUntil != null)
      .map((c) => Date.parse(c.validUntil)),
  );
  if (
    ![observedAt, issuedAt, expiresAt].every(Number.isSafeInteger) ||
    observedAt <= 0 ||
    observedAt > issuedAt ||
    answers.data.results.some((r) => r.observedAt > issuedAt) ||
    issuedAt > now ||
    now >= expiresAt
  )
    return hold("outside_validity_window");

  // Rebuild in fixed order, never from caller-supplied receipt encodings.
  const payload = {
    schema,
    decision: "PASS",
    build,
    registrySha256: registry.hash,
    releaseSha256: release.hash,
    answersSha256: answers.hash,
    observedAt,
    issuedAt,
    expiresAt,
  };
  const bytes = Buffer.from(schema + "\0" + JSON.stringify(payload));
  let key;
  try {
    key = trustedKey(signing);
  } catch {
    return hold(signing ? "invalid_signing_key" : "invalid_verification_key");
  }
  if (signing) {
    const signature = sign(null, bytes, key).toString("base64");
    return { ...payload, signature };
  }

  try {
    if (
      Object.keys(receipt).length !== Object.keys(payload).length + 1 ||
      !Object.entries(payload).every(
        ([name, value]) => receipt[name] === value,
      ) ||
      !verify(null, bytes, key, base64(receipt.signature))
    )
      return hold("invalid_receipt");
  } catch {
    return hold("invalid_receipt");
  }
  return { decision: "PASS", reasons: [] };
}

try {
  const result = await run(process.argv.slice(2));
  console.log(JSON.stringify(result));
  process.exitCode = { PASS: 0, BLOCK: 1, HOLD: 2 }[result.decision];
} catch {
  // File names, JSON parser errors and crypto exceptions can contain secrets.
  console.log(JSON.stringify(hold("invalid_input")));
  process.exitCode = 2;
}
