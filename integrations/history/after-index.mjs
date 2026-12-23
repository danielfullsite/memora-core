import { record } from "./record.mjs";
const result = await record(process.argv.slice(2), process.env);
process.exitCode = { PASS: 0, BLOCK: 1, HOLD: 2 }[result.decision] ?? 2;
console.log(JSON.stringify(result));
