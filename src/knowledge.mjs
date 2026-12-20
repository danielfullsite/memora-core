// The digest identifies an exact reference. Keep an independently approved
// digest to establish trust in a particular revision.
const schema = "memora.knowledge.v1";
const observation = "memora.observation.v1";
const encoder = new TextEncoder();
const alias = (s) => typeof s === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(s);
const hash = (s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);

function check(ok) {
  if (!ok) throw new TypeError("INVALID_EVIDENCE");
}

// Accept only the plain fields in the exchange format. In particular, extra
// context such as prompts or transcripts must never become part of a handoff.
function record(obj, keys) {
  check(obj !== null && typeof obj === "object" && !Array.isArray(obj));
  const prototype = Object.getPrototypeOf(obj);
  check(prototype === Object.prototype || prototype === null);
  check(Reflect.ownKeys(obj).length === keys.length);
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(obj, key);
    check(field?.enumerable && Object.hasOwn(field, "value"));
  }
}

function normalize(items, allowMisses = false) {
  check(Array.isArray(items) && items.length >= 1 && items.length <= 100);
  check(Reflect.ownKeys(items).length === items.length + 1);
  const ids = new Set();
  const rows = [];
  for (let i = 0; i < items.length; i++) {
    const item = Object.getOwnPropertyDescriptor(items, i)?.value;
    record(item, ["id", "source", "value"]);
    const { id, source, value } = item;
    check(alias(id) && !ids.has(id));
    check(alias(source) || (allowMisses && source === null));
    check(alias(value) || (allowMisses && value === null));
    ids.add(id);
    rows.push({ id, source, value });
  }
  // Ordinal ASCII order makes the digest independent of the browser locale.
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function seal(input) {
  record(input, ["revision", "parent", "entries"]);
  const { revision, parent } = input;
  check(Number.isSafeInteger(revision) && revision >= 1);
  check(revision === 1 ? parent === null : hash(parent));
  // Canonical bytes are compact UTF-8 JSON in these exact key orders,
  // including schema and ancestry, excluding the digest itself.
  const body = { schema, revision, parent, entries: normalize(input.entries) };
  const bytes = encoder.encode(JSON.stringify(body));
  const result = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(result), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return { ...body, digest };
}

export async function verify(snapshot) {
  record(snapshot, ["schema", "revision", "parent", "entries", "digest"]);
  const { revision, parent, entries, digest } = snapshot;
  check(snapshot.schema === schema && hash(digest));
  const canonical = await seal({ revision, parent, entries });
  check(canonical.digest === digest);
  return canonical;
}

export async function nextVersion(snapshot, entries) {
  const parent = await verify(snapshot);
  return seal({
    revision: parent.revision + 1,
    parent: parent.digest,
    entries,
  });
}

export async function diff(before, after) {
  const [a, b] = await Promise.all([verify(before), verify(after)]);
  check(b.revision === a.revision + 1 && b.parent === a.digest);
  const prior = new Map(a.entries.map((entry) => [entry.id, entry]));
  const added = [],
    changed = [];
  for (const { id, source, value } of b.entries) {
    const old = prior.get(id);
    if (!old) added.push(id);
    else if (old.source !== source || old.value !== value) changed.push(id);
    prior.delete(id);
  }
  return { changed, added, removed: [...prior.keys()] };
}

function readObservation(input) {
  record(input, ["schema", "agent", "revision", "digest", "results"]);
  check(input.schema === observation && alias(input.agent));
  return {
    revision: input.revision,
    digest: input.digest,
    results: normalize(input.results, true),
  };
}

// Shared exact comparison after schema validation. Explicit null means
// that the observer measured a miss, unlike an absent observation.
export function compareFact(expected, observed) {
  return {
    sourceOk: observed.source === expected.source,
    valueOk: observed.value === expected.value,
  };
}

export async function compare(snapshot, previous, current) {
  try {
    const left = readObservation(previous);
    const right = readObservation(current);
    const reference = await verify(snapshot);
    for (const run of [left, right]) {
      check(
        run.revision === reference.revision && run.digest === reference.digest,
      );
      check(run.results.length === reference.entries.length);
    }
    let regressions = 0,
      fixes = 0,
      failures = 0;
    const rows = reference.entries.map(({ id, source, value }, i) => {
      const a = left.results[i],
        b = right.results[i];
      check(a.id === id && b.id === id);
      const before = a.source === source && a.value === value;
      const { sourceOk, valueOk } = compareFact({ source, value }, b);
      const after = sourceOk && valueOk;
      if (before && !after) regressions++;
      if (!before && after) fixes++;
      if (!after) failures++;
      return { id, before, after, sourceOk, valueOk };
    });
    return {
      status: failures ? "FAIL" : "PASS",
      regressions,
      fixes,
      failures,
      rows,
      reason: null,
    };
  } catch {
    // An incomplete pair is never a passing result or a partial score.
    return {
      status: "HOLD",
      regressions: 0,
      fixes: 0,
      failures: 0,
      rows: [],
      reason: "INVALID_EVIDENCE",
    };
  }
}
