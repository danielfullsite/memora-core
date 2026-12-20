#!/usr/bin/env node
import { appendFile, lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { parseCases } from "../src/evaluate.js";
import {
  assessRun,
  FILE_LIMIT,
  parseGateProject,
  PROJECT_LIMIT,
} from "../src/projects.js";

const defaults = [".memora/project.json", ".memora/candidate.json"];
const examples = new Set([
  "00000000-0000-4000-8000-000000000002", // Autopilot browser demo
  "00000000-0000-4000-8000-000000000001", // Release ZIP
  "79b6d3f7-7915-4906-81ef-375139a92c11", // Projects ZIP
  "310cab61-fcea-4236-98a3-c88a8d85757b", // Projects browser demo
]);
const usage = `Memora release gate · Node.js 22+
memora-core --project [PROJECT CANDIDATE] [--json]

Defaults to .memora/project.json and .memora/candidate.json.
Supply both paths to override the defaults. JSON and CSV candidates are supported.
--github also writes GitHub Actions outputs and a step summary.
Exit 0 PASS, 1 FAIL, 2 INVALID.`;

class Invalid extends Error {}

function identical(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino;
}

async function readInput(path, limit, github, label) {
  try {
    if (github) {
      const rel = relative(process.cwd(), await realpath(path));
      if (
        isAbsolute(path) ||
        isAbsolute(rel) ||
        rel === ".." ||
        rel.startsWith(".." + sep)
      )
        throw Error();
    }
    const file = await lstat(path);
    if (!file.isFile() || file.size > limit) throw Error();
    const data = await readFile(path);
    if (data.length > limit) throw Error();
    return {
      file,
      text: new TextDecoder("utf-8", { fatal: true }).decode(data),
    };
  } catch {
    throw new Invalid(`Check the ${label} path, UTF-8 encoding and file size.`);
  }
}

async function compare([projectPath, candidatePath], github, explicit) {
  const source = await readInput(projectPath, FILE_LIMIT, github, "project");
  let project;
  try {
    project = parseGateProject(source.text);
  } catch {
    throw new Invalid(
      "Export a single project including the baseline and release rules.",
    );
  }
  const demo = examples.has(project.id.toLowerCase());
  if (demo && (github || process.env.GITHUB_ACTIONS || !explicit))
    throw new Invalid(
      "Demo projects are for explicit local examples only. Export your own project.",
    );
  const candidate = await readInput(
    candidatePath,
    PROJECT_LIMIT,
    github,
    "candidate",
  );
  if (identical(source.file, candidate.file))
    throw new Invalid("Use separate project and candidate files.");
  let result;
  try {
    result = assessRun(project, parseCases(candidate.text, candidatePath));
  } catch {
    throw new Invalid(
      "Check candidate JSON or CSV. Match baseline questions, categories and expected IDs in order.",
    );
  }

  // Keep the public report aggregate-only even if assessRun adds diagnostics.
  const {
    passed,
    total,
    baselineCorrect,
    correct,
    regressions,
    fixes,
    criticalFailures,
  } = result;
  return {
    outputs: {
      status: passed ? "PASS" : "FAIL",
      passed,
      total,
      baselineCorrect,
      correct,
      regressions,
      fixes,
      criticalFailures,
    },
    demo,
    details: [
      `- Correct · baseline ${baselineCorrect}/${total} → candidate ${correct}/${total} (minimum ${result.minAccuracy}%)`,
      `- Regressions · ${regressions} (maximum ${result.maxRegressions})`,
      `- Fixes · ${fixes}`,
      `- Critical failures · ${criticalFailures}/${result.criticalTotal} (maximum 0)`,
      "",
      passed
        ? "The supplied candidate meets the project's release rules."
        : "Review lost answers and critical cases before releasing. Fixes do not offset regressions.",
    ].join("\n"),
  };
}

async function metadata(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function publish(paths, report, outputs) {
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  try {
    if (!output || !summary) throw Error();
    const files = [...paths, summary, output];
    const stats = await Promise.all(files.map(metadata));
    // Guard both inputs and the other runner file, including hard links.
    for (let i = paths.length; i < files.length; i++) {
      if (stats[i] && !stats[i].isFile()) throw Error();
      for (let j = 0; j < i; j++)
        if (
          resolve(files[i]) === resolve(files[j]) ||
          identical(stats[i], stats[j])
        )
          throw Error();
    }
    const lines = Object.entries(outputs).map(
      ([key, value]) => `${key}=${value}\n`,
    );
    await appendFile(summary, "\n## " + report + "\n");
    await appendFile(output, lines.join(""));
  } catch {
    throw new Invalid(
      "Check GITHUB_OUTPUT and GITHUB_STEP_SUMMARY. Use separate writable files.",
    );
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      github: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const paths = positionals.length ? positionals : defaults;
  let result;
  try {
    if (paths.length !== 2)
      throw new Invalid("Provide both project and candidate paths or neither.");
    result = await compare(paths, values.github, positionals.length === 2);
  } catch (error) {
    result = {
      outputs: { status: "INVALID", passed: false },
      details: error instanceof Invalid ? error.message : "Check input data.",
    };
  }
  const { outputs, details, demo } = result;
  const report = `Memora release gate · ${demo ? "DEMO · " : ""}${outputs.status}\n\n${details}`;
  if (values.github) await publish(paths, report, outputs);
  if (values.json)
    console.log(JSON.stringify({ ...outputs, ...(demo && { demo: true }) }));
  else if (outputs.status === "INVALID") console.error(report);
  else console.log(report);
  return { PASS: 0, FAIL: 1, INVALID: 2 }[outputs.status];
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(
    "Memora release gate · INVALID\n\n" +
      (error instanceof Invalid
        ? error.message
        : "Invalid arguments. See --help."),
  );
  process.exitCode = 2;
}
