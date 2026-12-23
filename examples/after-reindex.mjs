// Invoke from a trusted index completion job. The caller owns the private history directory.
import { writeFile } from "node:fs/promises";
import { readEvidence } from "../cli/read-evidence.mjs";
import { assessScopedChange } from "../src/index.js";

async function run(args) {
  const [registry, release, answers, build, destination] = args;
  if (args.length !== 5 || !/^[a-f0-9]{64}$/.test(build)) throw Error();
  const evidence = await Promise.all(
    [registry, release, answers].map(async path => (await readEvidence(path)).data),
  );
  const now = Date.now();
  const report = await assessScopedChange(...evidence, build, now);
  const receipt = {
    schema: "memora.local-review.v1",
    checkedAt: new Date(now).toISOString(),
    build,
    report,
  };
  // Only store the aggregate report and row ordinals. Never replace a previous review.
  await writeFile(destination, JSON.stringify(receipt) + "\n", {
    mode: 0o600, flag: "wx", flush: true,
  });
  return report;
}

try {
  const report = await run(process.argv.slice(2));
  process.exitCode = { PASS: 0, BLOCK: 1, HOLD: 2 }[report.decision] ?? 2;
  console.log(JSON.stringify(report));
} catch {
  process.exitCode = 2;
  console.log(JSON.stringify({ decision: "HOLD", reasons: ["input_or_history_error"] }));
}
