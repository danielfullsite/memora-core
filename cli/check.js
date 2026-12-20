#!/usr/bin/env node
import { appendFile, readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseCases } from "../src/evaluate.js";
import { check, summarize } from "../src/checks.js";

const help = `Memora Checks · compare paired retrieval results

Usage: memora-core BASELINE CANDIDATE [options]

  BASELINE CANDIDATE    Ordered UTF-8 CSV or JSON files with question, expected and actual
  --max-regressions N   Maximum newly incorrect cases (integer 0–100000, default 0)
  --min-accuracy PCT    Minimum candidate accuracy (integer 0–100, default 0)
  --json                Print only an aggregate JSON summary
  --github-summary      Append aggregate Markdown to GITHUB_STEP_SUMMARY
  -h, --help            Show this help

Exit codes: 0 passed, 1 failed a threshold, 2 invalid arguments, input or output.`;

function option(name, values) {
  const list = values[name];
  if (list === undefined) return 0;
  if (list.length !== 1 || !/^\d+$/.test(list[0]))
    throw Error(`Supply --${name} once with a nonnegative integer.`);
  return Number(list[0]);
}

async function load(file, label) {
  let info, raw;
  try {
    info = await stat(file);
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw Error();
    raw = new TextDecoder("utf-8", { fatal: true }).decode(
      await readFile(file),
    );
  } catch {
    throw Error(`${label} must be a readable UTF-8 file up to 64 MiB.`);
  }
  return { info, rows: parseCases(raw, file) };
}

function display(s, markdown = false) {
  const rate = (hits, total) =>
    total ? `${hits}/${total} (${((100 * hits) / total).toFixed(2)}%)` : "N/A";
  const lines = [
    ["Metric", "Baseline", "Candidate"],
    [
      "Accuracy",
      ...[s.baseline, s.candidate].map((r) => rate(r.correct, s.total)),
    ],
    [
      "Top-1 retrieval",
      ...[s.baseline, s.candidate].map((r) => rate(r.hits, r.answerable)),
    ],
    [
      "Abstention",
      ...[s.baseline, s.candidate].map((r) =>
        rate(r.rejected, s.total - r.answerable),
      ),
    ],
  ];
  const table = markdown
    ? lines.map((r) => "| " + r.join(" | ") + " |")
    : lines.map(([label, a, b]) => label.padEnd(18) + a.padEnd(28) + b);
  if (markdown) table.splice(1, 0, "| --- | ---: | ---: |");
  return [
    (markdown ? "## " : "") + "Memora Checks · " + (s.passed ? "PASS" : "FAIL"),
    "",
    ...table,
    "",
    `${s.fixes} fixes · ${s.regressions} regressions · ${s.unchanged} unchanged`,
    "",
    `Maximum regressions ${s.maxRegressions} · Minimum accuracy ${s.minAccuracy}%`,
  ].join("\n");
}

async function appendSummary(summary, inputs) {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) throw Error("--github-summary requires GITHUB_STEP_SUMMARY.");
  try {
    const file = await stat(path).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
    if (
      file &&
      (!file.isFile() ||
        inputs.some(
          ({ info }) => file.dev === info.dev && file.ino === info.ino,
        ))
    )
      throw Error();
    await appendFile(
      path,
      `\n${display(summary, true)}\n\n`,
    );
  } catch {
    throw Error(
      "Cannot append to GITHUB_STEP_SUMMARY. Use a writable file separate from both inputs.",
    );
  }
}

async function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        "max-regressions": { type: "string", multiple: true },
        "min-accuracy": { type: "string", multiple: true },
        json: { type: "boolean" },
        "github-summary": { type: "boolean" },
      },
    });
  } catch {
    throw Error("Invalid arguments. See --help.");
  }
  const { positionals, values } = args;
  if (values.help) {
    console.log(help);
    return 0;
  }
  if (positionals.length !== 2)
    throw Error("Specify BASELINE and CANDIDATE. See --help.");
  const options = {
    maxRegressions: option("max-regressions", values),
    minAccuracy: option("min-accuracy", values),
  };
  const baseline = await load(positionals[0], "Baseline");
  const candidate = await load(positionals[1], "Candidate");
  const summary = summarize(check(baseline.rows, candidate.rows, options));
  if (values["github-summary"])
    await appendSummary(summary, [baseline, candidate]);
  console.log(values.json ? JSON.stringify(summary) : display(summary));
  return summary.passed ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error("Memora Checks · " + err.message);
  process.exitCode = 2;
}
