import * as crypto from "node:crypto";
import { validateReceipt } from "./guardReceipt.js";
import { validatePairedReceipt } from "./pairedReceipt.js";

const envelope = "memora-autopilot-case-v3";
function normalize(body) {
  return body?.schema === "memora.paired.v1"
    ? validatePairedReceipt(body)
    : validateReceipt(body);
}
function message(payload) {
  return Buffer.from(
    [envelope, JSON.stringify(payload)].join("\u0000"),
    "utf8",
  );
}
function requireKey(key, type) {
  if (key?.type !== type || key.asymmetricKeyType !== "ed25519")
    throw new TypeError("Expected an Ed25519 key");
}

export function signReceipt(body, privateKey) {
  requireKey(privateKey, "private");
  const payload = normalize(body);
  const signature = crypto.sign(null, message(payload), privateKey);
  return { schema: envelope, payload, signature: signature.toString("base64") };
}

export function verifyReceipt(value, publicKey) {
  if (value?.schema !== envelope)
    return { signatureStatus: "unsigned", payload: normalize(value) };
  requireKey(publicKey, "public");
  const names = Reflect.ownKeys(value);
  if (
    names.length !== 3 ||
    !["payload", "schema", "signature"].every((k) => names.includes(k)) ||
    typeof value.signature !== "string" ||
    value.signature.length !== 88
  )
    throw new TypeError("Malformed envelope");
  const payload = normalize(value.payload);
  const signature = Buffer.from(value.signature, "base64");
  if (
    signature.length !== 64 ||
    signature.toString("base64") !== value.signature ||
    !crypto.verify(null, message(payload), publicKey, signature)
  )
    throw new Error("Signature check failed");
  return { signatureStatus: "verified", payload };
}
