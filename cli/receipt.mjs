#!/usr/bin/env node
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readEvidence } from "./read-evidence.mjs";
import { signReceipt, verifyReceipt } from "../src/receipt.js";

try {
  const [action, file] = process.argv.slice(2);
  if (process.argv.length !== 4 || !["sign", "verify"].includes(action))
    throw Error();
  const { data } = await readEvidence(file);
  if (action === "sign") {
    const key = createPrivateKey({
      type: "pkcs8",
      format: "der",
      key: Buffer.from(process.env.MEMORA_CI_SIGN_KEY, "base64"),
    });
    console.log(JSON.stringify(signReceipt(data, key)));
  } else {
    const key =
      data?.schema === "memora-autopilot-case-v3"
        ? createPublicKey({
            type: "spki",
            format: "der",
            key: Buffer.from(process.env.MEMORA_CI_VERIFY_KEY, "base64"),
          })
        : undefined;
    const result = verifyReceipt(data, key);
    const status = result.payload.status;
    console.log(
      JSON.stringify({ status, signatureStatus: result.signatureStatus }),
    );
    process.exitCode =
      result.signatureStatus === "verified" ? Number(status !== "PASS") : 2;
  }
} catch {
  console.log(JSON.stringify({ signatureStatus: "invalid" }));
  process.exitCode = 2;
}
