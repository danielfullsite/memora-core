import { evaluate, MAX_CASES } from "./evaluate.js";
import { compareReports } from "./paired.js";

function language(options, allowed) {
  if (
    !options ||
    typeof options !== "object" ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => !allowed.includes(key))
  ) {
    throw new TypeError("Invalid Memora check options.");
  }
  const { lang = "en" } = options;
  if (lang !== "en" && lang !== "es")
    throw new TypeError("lang must be 'en' or 'es'.");
  return lang;
}

function validateRows(rows, lang) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_CASES) {
    throw new RangeError(
      lang === "es"
        ? "Incluye entre 1 y 100.000 casos de prueba."
        : "Provide between 1 and 100,000 test cases.",
    );
  }
  // Sparse arrays must fail before scoring. Array.map would skip the holes.
  for (const row of rows) {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      !Object.hasOwn(row, "expected") ||
      !Object.hasOwn(row, "question")
    ) {
      throw new TypeError(
        lang === "es"
          ? "Cada fila requiere los campos question y expected."
          : "Each row requires question and expected.",
      );
    }
  }
}

/** Compare the ordered test cases. Fixes never offset newly incorrect answers. */
export function check(baselineRows, candidateRows, options = {}) {
  const lang = language(options, ["maxRegressions", "minAccuracy", "lang"]);
  const { maxRegressions = 0, minAccuracy = 0 } = options;
  for (const [name, value, max] of [
    ["maxRegressions", maxRegressions, MAX_CASES],
    ["minAccuracy", minAccuracy, 100],
  ]) {
    if (!Number.isInteger(value) || value < 0 || value > max)
      throw new RangeError(
        lang === "es"
          ? `${name} debe ser un entero entre 0 y ${max}.`
          : `${name} must be an integer from 0 to ${max}.`,
      );
  }
  validateRows(baselineRows, lang);
  validateRows(candidateRows, lang);
  const baseline = evaluate(baselineRows, lang);
  const candidate = evaluate(candidateRows, lang);
  const comparison = compareReports(baseline, candidate, lang);
  // Compare integer counts, independent of any display rounding.
  const passed =
    comparison.losses <= maxRegressions &&
    100 * candidate.correct >= minAccuracy * candidate.total;
  return {
    passed,
    baseline,
    candidate,
    comparison,
    maxRegressions,
    minAccuracy,
  };
}

/** Collect predictions in order, one call at a time, without sending labels. */
export async function collect(rows, retrieve, options = {}) {
  const lang = language(options, ["lang"]);
  if (typeof retrieve !== "function")
    throw new TypeError(
      lang === "es"
        ? "retrieve debe ser una función."
        : "retrieve must be a function.",
    );
  validateRows(rows, lang);
  // Validate all reference labels and pairing keys before the first call.
  const reference = evaluate(
    rows.map(({ question, category, expected }) => ({
      question,
      category,
      expected,
      actual: null,
    })),
    lang,
  );
  compareReports(reference, reference, lang);
  const output = [];
  for (const [
    index,
    { question, category, expected },
  ] of reference.cases.entries()) {
    const value = await retrieve(question.trim(), { category, index });
    let actual;
    try {
      // Stop immediately on malformed output, including undefined.
      actual = evaluate([{ expected, actual: value }], lang).cases[0].actual;
    } catch {
      throw new TypeError(
        lang === "es"
          ? `Caso ${index + 1}. Devuelve un ID de nota válido o null.`
          : `Case ${index + 1}. Return a valid note ID or null.`,
      );
    }
    const row = { question, expected, actual };
    if (category !== undefined) row.category = category;
    output.push(row);
  }
  return output;
}

function counts({ correct, accuracy, answerable, hits, rejected }) {
  return { correct, accuracy, answerable, hits, rejected };
}

/** The CLI's explicit aggregate allowlist. Full reports include case data. */
export function summarize({
  passed,
  baseline,
  candidate,
  comparison,
  maxRegressions,
  minAccuracy,
}) {
  const { total, wins, losses, unchanged, delta, pValue } = comparison;
  return {
    passed,
    total,
    baseline: counts(baseline),
    candidate: counts(candidate),
    fixes: wins,
    regressions: losses,
    unchanged,
    delta,
    pValue,
    maxRegressions,
    minAccuracy,
  };
}
