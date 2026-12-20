// Validate a single local reference file and evaluate its candidate.
import { check } from "./checks.js";

export const PROJECT_LIMIT = 2 * 1024 * 1024;
export const FILE_LIMIT = PROJECT_LIMIT + 1024;
export const MAX_RUNS = 20;
const utf8 = new TextEncoder();
const size = (v) => utf8.encode(v).byteLength;

function say(lang) {
  return (en, es) => {
    throw new Error(lang === "es" ? es : en);
  };
}
function text(value, max, fail) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > max ||
    /[\p{Cc}]/u.test(value)
  )
    fail(
      "Use a short name without control characters.",
      "Escribe un nombre corto sin caracteres de control.",
    );
  return value.trim();
}
function rules(x, count, fail) {
  if (
    !Array.isArray(x.critical) ||
    x.critical.length > count ||
    new Set(x.critical).size !== x.critical.length ||
    x.critical.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= count)
  )
    fail(
      "Check the list of critical questions.",
      "Revisa la lista de preguntas críticas.",
    );
  const { maxRegressions, minAccuracy } = x;
  if (
    !Number.isInteger(maxRegressions) ||
    maxRegressions < 0 ||
    maxRegressions > count ||
    !Number.isInteger(minAccuracy) ||
    minAccuracy < 0 ||
    minAccuracy > 100
  )
    fail(
      "Check the regression and accuracy limits.",
      "Revisa los límites de regresiones y aciertos.",
    );
  return {
    maxRegressions,
    minAccuracy,
    critical: [...x.critical].sort((a, b) => a - b),
  };
}
export function validateProject(x, lang = "en") {
  return checkProject(x, lang, false);
}

function checkProject(x, lang, single) {
  const fail = say(lang);
  if (
    typeof x?.id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x.id)
  )
    fail("Invalid project ID.", "Identificador de proyecto no válido.");
  if (
    !Array.isArray(x.runs) ||
    (single ? x.runs.length !== 1 : x.runs.length < 2) ||
    x.runs.length > MAX_RUNS ||
    !Number.isInteger(x.baseline) ||
    x.baseline < 0 ||
    x.baseline >= x.runs.length
  )
    fail(
      single
        ? "Version 2 requires exactly one reference."
        : "Use 2 to 20 runs and a valid baseline.",
      single
        ? "La versión 2 requiere una sola referencia."
        : "Usa entre 2 y 20 versiones y una referencia válida.",
    );
  const names = new Set(),
    runs = [];
  for (const run of x.runs) {
    const label = text(run?.label, 48, fail);
    if (names.has(label))
      fail(
        "Choose a distinct label for each run.",
        "Elige un nombre distinto para cada versión.",
      );
    names.add(label);
    if (
      !Array.isArray(run.cases) ||
      run.cases.length > 2000 ||
      !run.cases.length
    )
      fail(
        "Each run needs 1 to 2,000 questions.",
        "Cada versión requiere entre 1 y 2.000 preguntas.",
      );
    const { candidate } = check(runs[0]?.cases ?? run.cases, run.cases, {
      lang,
    });
    const cases = candidate.cases.map(
      ({ question, category, expected, actual }) => ({
        question: question.trim(),
        ...(category && { category }),
        expected,
        actual,
      }),
    );
    runs.push({ label, cases });
  }
  const clean = {
    id: x.id,
    name: text(x.name, 60, fail),
    baseline: x.baseline,
    ...rules(x, runs[0].cases.length, fail),
    runs,
  };
  if (size(JSON.stringify([clean])) > PROJECT_LIMIT)
    fail(
      "This project exceeds 2 MiB. Use a smaller test set.",
      "El proyecto supera 2 MiB. Usa menos casos por versión.",
    );
  return clean;
}
export function parseGateProject(source, lang = "en") {
  return readReference(source, lang, true);
}
export function parseProject(source, lang = "en") {
  return readReference(source, lang, false);
}
function readReference(source, lang, allowSingle) {
  const fail = say(lang);
  if (
    typeof source !== "string" ||
    source.length > FILE_LIMIT ||
    size(source) > FILE_LIMIT
  )
    fail(
      "Project files must be 2 MiB or less plus the header.",
      "Usa un proyecto de hasta 2 MiB más el encabezado.",
    );
  let x;
  try {
    x = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {}
  if (
    x?.format !== "memora-project" ||
    (x.version !== 1 && !(allowSingle && x.version === 2))
  )
    fail(
      "Select a Memora project JSON export.",
      "Elige una exportación de proyecto JSON de Memora.",
    );
  return checkProject(x.project, lang, x.version === 2);
}

// Only a digest is allowed in a candidate. Never include the trace itself.
export function traceDigest(row) {
  const field = Object.getOwnPropertyDescriptor(row, "evidence");
  if (!field) return;
  const value = field.value;
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Reflect.ownKeys(value).length === 1
  ) {
    const hash = Object.getOwnPropertyDescriptor(value, "sha256")?.value;
    if (typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)) return hash;
  }
  throw new TypeError("Invalid evidence digest");
}

// The reference must be a validated project. Critical questions block a
// release even when they were already wrong in the baseline.
export function assessRun(project, cases, lang = "en") {
  const ref = project.runs[project.baseline].cases;
  const { critical, maxRegressions, minAccuracy } = rules(
    project,
    ref.length,
    say(lang),
  );
  const { baseline, candidate, comparison, passed } = check(ref, cases, {
    lang,
    maxRegressions,
    minAccuracy,
  });
  cases.forEach(traceDigest);
  let criticalFailures = 0;
  for (const index of critical) {
    const { expected, actual } = candidate.cases[index];
    if (expected !== actual) criticalFailures++;
  }
  return {
    passed: passed && criticalFailures === 0,
    total: candidate.total,
    correct: candidate.correct,
    regressions: comparison.losses,
    fixes: comparison.wins,
    criticalFailures,
    criticalTotal: critical.length,
    baselineCorrect: baseline.correct,
    minAccuracy,
    maxRegressions,
  };
}
