// Exact two-sided McNemar test conditioned on the number of discordant pairs.
// Scale binomial coefficients by their maximum and sum one symmetric half.
// Starting at the mode avoids overflowing factorials and underflowing 2^-n.
function exactMcNemar(wins, losses) {
  const n = wins + losses;
  const cutoff = Math.min(wins, losses);
  const mode = Math.floor(n / 2);
  if (cutoff === mode) return 1; // Includes ties and no discordant pairs.

  let weight = 1;
  let half = n % 2 === 0 ? 0.5 : 1; // For even n the central term is shared.
  let tail = 0;
  for (let k = mode; k > 0; k--) {
    weight *= k / (n - k + 1);
    if (!weight) break;
    half += weight;
    if (k - 1 <= cutoff) tail += weight;
  }
  return tail / half;
}

/** Compare two evaluate() reports in their original order, with optional categories. */
export function compareReports(before, after, lang = "en") {
  const es = lang === "es";
  function fail(en, spanish, number) {
    const prefix = number ? `${es ? "Caso" : "Case"} ${number}. ` : "";
    throw new Error(prefix + (es ? spanish : en));
  }

  const total = before?.cases?.length;
  if (
    !Array.isArray(before?.cases) ||
    !Array.isArray(after?.cases) ||
    !total ||
    total !== after.cases.length ||
    total !== before.total ||
    total !== after.total
  )
    fail(
      "Both reports must have the same number of cases and at least one case.",
      "Ambos informes deben tener el mismo número de casos y al menos uno.",
    );

  const seen = new Set();
  const changes = [];
  let wins = 0,
    losses = 0;
  for (let i = 0; i < total; i++) {
    const a = before.cases[i];
    const b = after.cases[i];
    const number = i + 1;
    const question = a.question?.trim();
    if (!question || !b.question?.trim())
      fail(
        "Every case needs a question for comparison.",
        "Cada caso requiere una pregunta para comparar.",
        number,
      );
    if (question !== b.question.trim() || a.category !== b.category)
      fail(
        "Match the questions and categories in the same order.",
        "Las preguntas y categorías deben coincidir en el mismo orden.",
        number,
      );
    if (a.expected !== b.expected)
      fail(
        "The expected note ID changed between reports.",
        "El ID de la memoria esperada cambió entre informes.",
        number,
      );

    const key = JSON.stringify([a.category, question]);
    if (seen.has(key))
      fail(
        "Duplicate question in the same category. Each pair must be unique.",
        "Pregunta repetida en la misma categoría. Cada par debe ser único.",
        number,
      );
    seen.add(key);

    const wasCorrect = a.expected === a.actual;
    const won = b.expected === b.actual;
    if (wasCorrect === won) continue;
    if (won) wins++;
    else losses++;
    changes.push({
      number,
      question,
      expected: a.expected,
      before: a.actual,
      after: b.actual,
      won,
    });
  }

  return {
    total,
    wins,
    losses,
    unchanged: total - wins - losses,
    delta: (wins - losses) / total,
    pValue: exactMcNemar(wins, losses),
    changes,
  };
}
