// A plan describes obligations, never a verdict. All names and values below
// are local inputs. Do not send this object to a public status or CI log.
import { diff } from "./knowledge.mjs";

const valid = (s, re) => typeof s === "string" && re.test(s);
const id = (s) => valid(s, /^[A-Za-z0-9_-]{1,55}$/); // release v1
const source = (s) => valid(s, /^[A-Za-z0-9_-]{1,64}$/); // Integrity v1
const alias = (s) => valid(s, /^[A-Za-z0-9_.-]{1,64}$/); // knowledge v1
const hold = (reason) => ({ reasons: [reason], changes: [], required: [] });
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function isDemo(project, candidateDigest) {
  // Includes legacy demo-prefixed projects. Detect the bundled example even
  // if a caller changes the project name without changing its candidate.
  return (
    valid(
      project,
      /(?:^|[-_])(?:demo|sample|example|simulation|synthetic|template)/i,
    ) ||
    candidateDigest ===
      "fcdc2595651412b5c387f6a4be3f59c045ff9ddcb564aeaa9df335b0e91831a6"
  );
}

function requireValid(condition) {
  if (!condition) throw new TypeError("Invalid plan input");
}

// Snapshot the declared JSON fields before the first asynchronous operation.
// In particular, registry fields cannot be accessors or change during hashing.
function field(value, name) {
  const item = Object.getOwnPropertyDescriptor(value, name);
  requireValid(item?.enumerable && Object.hasOwn(item, "value"));
  return item.value;
}

function record(value, keys) {
  requireValid(value && typeof value === "object" && !Array.isArray(value));
  const proto = Object.getPrototypeOf(value);
  requireValid(
    (proto === null || proto === Object.prototype) &&
      Reflect.ownKeys(value).length === keys.length,
  );
  return Object.fromEntries(keys.map((k) => [k, field(value, k)]));
}

function list(value, read, unique) {
  requireValid(
    Array.isArray(value) &&
      value.length <= 100 &&
      Reflect.ownKeys(value).length === value.length + 1,
  );
  const items = Array.from({ length: value.length }, (_, i) =>
    read(field(value, i)),
  );
  if (unique) requireValid(new Set(items.map(unique)).size === items.length);
  return items;
}

function sources(value) {
  return list(
    value,
    (s) => {
      requireValid(source(s));
      return s;
    },
    (s) => s,
  );
}

function readRegistry(input) {
  const registry = record(input, [
    "schema",
    "project",
    "baselineDigest",
    "agents",
    "protections",
  ]);
  requireValid(
    registry.schema === "memora.registry.v1" &&
      id(registry.project) &&
      valid(registry.baselineDigest, /^[a-f0-9]{64}$/),
  );
  const agents = list(
    registry.agents,
    (a) => {
      const {
        agent,
        version,
        sources: current,
        previousSources,
      } = record(a, ["agent", "version", "sources", "previousSources"]);
      requireValid(id(agent) && alias(version));
      return {
        agent,
        current: new Set(sources(current)),
        previous: new Set(sources(previousSources)),
      };
    },
    (a) => a.agent,
  );
  requireValid(agents.length);
  const protections = list(
    registry.protections,
    (p) => {
      const pin = record(p, ["id", "agent", "rule", "forbidden"]);
      requireValid(id(pin.id) && id(pin.agent) && alias(pin.rule));
      return { ...pin, forbidden: sources(pin.forbidden) };
    },
    (p) => p.id,
  );
  return {
    ...registry,
    agents: agents.sort((a, b) => compare(a.agent, b.agent)),
    protections,
  };
}

function readSnapshot(input) {
  const copy = record(input, [
    "schema",
    "revision",
    "parent",
    "digest",
    "entries",
  ]);
  copy.entries = list(copy.entries, (e) => {
    const entry = record(e, ["id", "source", "value"]);
    requireValid(source(entry.source));
    return entry;
  });
  return copy;
}

export async function changePlan(baseline, candidate, registry) {
  let config;
  try {
    config = readRegistry(registry);
  } catch {
    return hold("invalid_registry");
  }
  let delta, before, after;
  try {
    before = readSnapshot(baseline);
    after = readSnapshot(candidate);
    delta = await diff(before, after);
  } catch {
    return hold("invalid_release");
  }
  if (config.baselineDigest !== before.digest) return hold("baseline_mismatch");
  if (isDemo(config.project, after.digest)) return hold("demo_input");

  const entries = (snapshot) =>
    new Map(
      snapshot.entries.map(({ id, source, value }) => [id, { source, value }]),
    );
  const prior = entries(before),
    active = entries(after);
  const changes = ["added", "changed", "removed"]
    .flatMap((kind) =>
      delta[kind].map((rule) => ({
        rule,
        kind,
        before: prior.get(rule) ?? null,
        after: active.get(rule) ?? null,
      })),
    )
    .sort((a, b) => compare(a.rule, b.rule));
  const changed = new Set(changes.map((c) => c.rule));
  const reasons = new Set();
  if (delta.removed.length) reasons.add("removed_rule");

  const agents = new Map(config.agents.map((a) => [a.agent, a]));
  const pinned = new Map();
  for (const pin of config.protections) {
    const reader = agents.get(pin.agent);
    const doc = active.get(pin.rule)?.source;
    if (!doc || !reader?.current.has(doc) || pin.forbidden.includes(doc))
      reasons.add("uncheckable_protection");
    if (!pinned.has(pin.rule)) pinned.set(pin.rule, new Map());
    const cases = pinned.get(pin.rule);
    if (!cases.has(pin.agent)) cases.set(pin.agent, []);
    cases.get(pin.agent).push(pin);
  }

  const required = [];
  for (const rule of [...active.keys()].sort()) {
    const next = active.get(rule).source;
    const old = prior.get(rule)?.source;
    const pins = pinned.get(rule);
    const readers = config.agents.filter((a) => a.current.has(next));
    if (!readers.length) reasons.add("missing_dependency");

    // A pin also satisfies generic coverage for its own agent and rule. All
    // pins survive, including multiple distinct cases on the same pair.
    for (const reader of config.agents) {
      const { agent, current, previous } = reader;
      const specific = pins?.get(agent);
      const impacted =
        changed.has(rule) &&
        (current.has(next) || current.has(old) || previous.has(old));
      const representative =
        !changed.has(rule) && !pins && reader === readers[0];
      if (!specific && !impacted && !representative) continue;
      if (!current.has(next)) reasons.add("unlinked_source");
      // Publication enforces every retained denial on every case of the pair.
      const deny = new Set(specific?.flatMap((p) => p.forbidden));
      if (old && old !== next) deny.add(old);
      if (deny.size > 100 || deny.has(next)) {
        reasons.add("uncheckable_protection");
        continue;
      }
      const cases = specific?.map((pin) => pin.id).sort() ?? [null];
      for (const id of cases) {
        if (required.length >= 100)
          return {
            reasons: [...reasons, "too_many_checks"],
            changes,
            required: [],
          };
        required.push({
          agent,
          rule,
          id,
          forbidden: [...deny].sort(),
        });
      }
    }
  }
  return { reasons: [...reasons], changes, required };
}
