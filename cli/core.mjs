#!/usr/bin/env node
import { readEvidence } from "./read-evidence.mjs";
import { integrity, pairedReceipt, parseGateProject } from "../src/index.js";

const [mode, ...args] = process.argv.slice(2);
if (mode === "--project") {
  process.argv.splice(2, 1);
  await import("./release.js");
} else if (mode === "--integrity") {
  let input;
  try {
    if (args.length === 1) input = (await readEvidence(args[0])).data;
  } catch {
    // A missing or unreadable file must fail the gate.
  }
  const report = integrity(input);
  console.log(JSON.stringify(report));
  process.exitCode = { PASS: 0, BLOCK: 1, HOLD: 2 }[report.decision];
} else if (mode === "--paired-receipt") {
  try {
    if (args.length !== 2) throw new Error();
    const [project, candidate] = await Promise.all(
      args.map((path) => readEvidence(path)),
    );
    if (project.bytes.equals(candidate.bytes)) throw new Error();
    const { runs, baseline, critical, minAccuracy, maxRegressions } =
      parseGateProject(project.bytes.toString("utf8"));
    const report = pairedReceipt(runs[baseline].cases, candidate.data, {
      critical,
      minAccuracy,
      maxRegressions,
    });
    console.log(JSON.stringify(report));
    process.exitCode = Number(report.status !== "PASS");
  } catch {
    console.log(JSON.stringify({ status: "INVALID" }));
    process.exitCode = 2;
  }
} else {
  await import("./check.js");
}
