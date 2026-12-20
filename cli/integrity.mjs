#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { review } from "../src/releaseIntegrity.mjs";
import { seal, nextVersion } from "../src/knowledge.mjs";
async function run() {
  const args = process.argv.slice(2);
  const load = async (path) => JSON.parse(await readFile(path, "utf8"));
  if (args[0] === "seal" && [2, 3].includes(args.length)) {
    const entries = await load(args[1]);
    const snapshot = args[2]
      ? await nextVersion(await load(args[2]), entries)
      : await seal({ revision: 1, parent: null, entries });
    console.log(JSON.stringify(snapshot));
    return 0;
  }
  const result = await review(args.length === 1 ? await load(args[0]) : null);
  console.log(JSON.stringify(result));
  return { PASS: 0, BLOCK: 1, HOLD: 2 }[result.decision];
}
try {
  process.exitCode = await run();
} catch {
  console.error(
    "HOLD · Invalid input. Use node cli/integrity.mjs FILE.json or seal ENTRIES.json [PREVIOUS.json]",
  );
  process.exitCode = 2;
}
