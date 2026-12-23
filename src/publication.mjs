// Structured observations only. The CI harness is responsible for authentic
// traces and an independently approved registry. This module never calls a model.
import { changePlan } from "./changePlan.mjs";
import { review } from "./releaseIntegrity.mjs";
import { compareFact } from "./knowledge.mjs";
import { decision } from "./integrityV1.js";

export const ANSWER_WINDOW_MS = 15 * 60 * 1000;
const sha = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const alias = (s) => typeof s === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(s);
const fields = (obj, keys) =>
  obj &&
  typeof obj === "object" &&
  !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length &&
  keys.every((k) => Object.hasOwn(obj, k));
const hold = (code) => ({ decision: "HOLD", reasons: [code], rows: [] });
const distinct = (a) => [...new Set(a)];
const pair = (c) => c.agent + "/" + c.rule;

function observations(answers, release, build, now, issues) {
  const rows = new Map();
  let error;
  if (
    !fields(answers, [
      "schema",
      "project",
      "digest",
      "build",
      "observedAt",
      "results",
    ]) ||
    answers.schema !== "memora.answers.v1" ||
    !Array.isArray(answers.results) ||
    answers.results.length > 100
  )
    error = "invalid_answers";
  else if (!sha(build) || answers.build !== build) error = "wrong_build";
  else if (
    answers.project !== release.project ||
    answers.digest !== release.candidate.digest
  )
    error = "wrong_answer_scope";
  else if (
    !Number.isSafeInteger(answers.observedAt) ||
    answers.observedAt <= 0 ||
    answers.observedAt > now ||
    now - answers.observedAt >= ANSWER_WINDOW_MS
  )
    error = "outside_answer_window";
  if (error) {
    issues.push(error);
    return { rows, error };
  }
  const ids = new Set(release.checks.map((c) => c.id));
  for (const r of answers.results) {
    if (!ids.has(r?.id)) {
      issues.push("unknown_answer");
      continue;
    }
    if (rows.has(r.id)) {
      issues.push("duplicate_answer");
      rows.set(r.id, null);
    } else rows.set(r.id, r);
  }
  return { rows };
}

function answerStatus(c, agent, fact, batch, answers, now) {
  if (batch.error) return hold(batch.error);
  const r = batch.rows.get(c.id);
  if (!r) return hold("missing_answer");
  const keys = ["id", "agent", "version", "rule", "source", "value"];
  const timed = Object.hasOwn(r, "observedAt");
  if (
    !fields(r, timed ? [...keys, "observedAt"] : keys) ||
    (r.source !== null && !alias(r.source)) ||
    (r.value !== null && !alias(r.value))
  )
    return hold("invalid_answer");
  if (
    r.agent !== c.agent ||
    r.rule !== c.rule ||
    r.version !== agent.version ||
    c.digest !== answers.digest
  )
    return hold("answer_binding_mismatch");
  const at = timed ? r.observedAt : answers.observedAt;
  if (!Number.isSafeInteger(at) || at < answers.observedAt || at > now)
    return hold("outside_answer_window");
  if (
    at < Date.parse(c.validFrom) ||
    (c.validUntil && at >= Date.parse(c.validUntil))
  )
    return hold("answer_outside_validity");
  const { sourceOk, valueOk } = compareFact(fact, r);
  const reasons = [];
  if (!sourceOk) reasons.push("answer_source_mismatch");
  if (!valueOk) reasons.push("answer_value_mismatch");
  return { decision: reasons.length ? "BLOCK" : "PASS", reasons };
}

// Keep all known violations even when a different obligation lacks evidence.
// Reports use only ordinals, counts and reason codes. Plans and proposals are
// separate, private artifacts that may contain workspace aliases.
export function assessChange(...args) {
  return assess(false, ...args);
}

// Opt in only with a complete, independently reviewed source inventory.
// Scope applies to the candidate top-k and the entire delivered context.
export function assessScopedChange(...args) {
  return assess(true, ...args);
}

async function assess(
  scopedSources,
  registry,
  release,
  answers,
  build,
  now = Date.now(),
) {
  try {
    [registry, release, answers] = structuredClone([
      registry,
      release,
      answers,
    ]);
    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      release?.schema !== "memora.release.v1"
    )
      return hold("invalid_publication");
    const plan = await changePlan(
      release.baseline,
      release.candidate,
      registry,
    );
    const issues = [...plan.reasons];
    if (registry?.project !== release.project) issues.push("project_mismatch");
    const scoped = !issues.some((r) =>
      [
        "invalid_registry",
        "baseline_mismatch",
        "invalid_release",
        "project_mismatch",
        "demo_input",
      ].includes(r),
    );
    if (!scoped) return hold(issues[0]);
    const agents = new Map(registry.agents.map((a) => [a.agent, a]));
    const facts = new Map(release.candidate.entries.map((e) => [e.id, e]));
    // The caller cannot opt out of a retained denial by clearing forbidden
    // on the new trace. Apply it to every case of that agent and rule.
    const banned = new Map();
    for (const p of registry.protections) {
      const key = pair(p);
      banned.set(key, distinct([...(banned.get(key) || []), ...p.forbidden]));
    }
    if (!Array.isArray(release.checks) || release.checks.length > 100)
      return hold("invalid_release");
    for (const c of release.checks) {
      if (!Array.isArray(c?.forbidden) || c.forbidden.length > 100)
        return hold("invalid_release");
      const pinned = banned.get(pair(c));
      if (pinned) {
        if (pinned.includes(facts.get(c.rule)?.source))
          issues.push("uncheckable_protection");
        else c.forbidden = distinct([...c.forbidden, ...pinned]);
      }
    }
    const report = await review(release, now);
    if (!report.rows.length) return hold("invalid_release");
    const batch = observations(answers, release, build, now, issues);
    const rows = report.rows.map((row) => {
      const c = release.checks[row.number - 1];
      const agent = agents.get(c.agent);
      const fact = facts.get(c.rule);
      const answer = !agent
        ? hold("unknown_agent")
        : !agent.sources.includes(fact.source)
          ? hold("unlinked_source")
          : answerStatus(c, agent, fact, batch, answers, now);
      const violations = [];
      if (scopedSources && agent && c.digest === release.candidate.digest) {
        const outside = (source) => !agent.sources.includes(source);
        if (c.after?.slice(0, release.k).some(outside))
          violations.push("ranking_out_of_scope");
        if (c.context?.some(outside))
          violations.push("context_out_of_scope");
      }
      return {
        ...row,
        decision: violations.length ? "BLOCK" : decision([row.decision, answer.decision]),
        reasons: distinct([...row.reasons, ...answer.reasons, ...violations]),
        answer: answer.decision,
      };
    });
    const missing = [],
      failed = [];
    for (const [i, task] of plan.required.entries()) {
      const matches = release.checks.flatMap((c, j) =>
        (task.id === null || c.id === task.id) &&
        c.agent === task.agent &&
        c.rule === task.rule &&
        c.digest === release.candidate.digest
          ? [rows[j].decision]
          : [],
      );
      if (!matches.length) {
        issues.push(task.id === null ? "missing_check" : "missing_protection");
        missing.push(i + 1);
      } else if (decision(matches) !== "PASS") failed.push(i + 1);
    }
    if (!plan.required.length) issues.push("no_obligations");
    return {
      decision: decision([
        report.decision,
        ...rows.map((r) => r.decision),
        issues.length ? "HOLD" : "PASS",
      ]),
      reasons: distinct([
        ...issues,
        ...report.reasons,
        ...rows.flatMap((r) => r.reasons),
      ]),
      changes: report.changes,
      coverage: {
        required: plan.required.length,
        passed: plan.required.length - missing.length - failed.length,
        missing,
        unresolved: failed,
      },
      rows,
    };
  } catch {
    return hold("invalid_publication");
  }
}

// This never updates the approved registry. A reviewer promotes the new file
// and retains each case's private input with the same stable id in the harness.
export async function proposeProtections(
  registry,
  release,
  answers,
  build,
  now = Date.now(),
) {
  try {
    [registry, release, answers] = structuredClone([
      registry,
      release,
      answers,
    ]);
    const report = await assessChange(registry, release, answers, build, now);
    if (report.decision !== "BLOCK") return null;
    const plan = await changePlan(
      release.baseline,
      release.candidate,
      registry,
    );
    if (plan.reasons.length) return null;
    const pins = new Map(registry.protections.map((p) => [p.id, p]));
    let changed = false;
    for (const row of report.rows) {
      if (row.decision !== "BLOCK") continue;
      const c = release.checks[row.number - 1];
      const required = plan.required.filter((p) => pair(p) === pair(c));
      if (
        !required.length &&
        !registry.agents.some(
          (a) =>
            a.agent === c.agent &&
            a.sources.includes(
              release.candidate.entries.find((e) => e.id === c.rule)?.source,
            ),
        )
      )
        return null;
      const old = pins.get(c.id);
      if (old && pair(old) !== pair(c)) return null;
      const moved = plan.changes.find((e) => e.rule === c.rule);
      const retired =
        moved?.before && moved.before.source !== moved.after?.source
          ? [moved.before.source]
          : [];
      const forbidden = distinct([
        ...(old?.forbidden ?? []),
        ...c.forbidden,
        ...retired,
      ]).sort();
      if (!old || old.forbidden.length !== forbidden.length) changed = true;
      pins.set(c.id, { id: c.id, agent: c.agent, rule: c.rule, forbidden });
    }
    registry.protections = [...pins.values()];
    if (
      !changed ||
      (await changePlan(release.baseline, release.candidate, registry)).reasons
        .length
    )
      return null;
    return registry;
  } catch {
    return null;
  }
}
