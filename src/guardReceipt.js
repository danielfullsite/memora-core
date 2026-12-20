// One data-only boundary for local previews and server-side imports.
// Structural consistency does not prove who ran a check or where.
const count = n => Number.isInteger(n) && n >= 0 && n <= 2000;
const git = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const reasons = { unexpectedSource: count, missingSource: count, wrongSource: count };
const shape = {
  schema: name => name === 'memora-autopilot-case-v2',
  gitBinding: {
    version: v => v === 1, revision: git, baseRevision: git,
    runnerSha256: digest, workerSha256: digest,
  },
  baseObservationsSha256: digest, observationsSha256: digest,
  total: count, passed: count, newRegressions: count, stillFailing: count, recovered: count,
  baseComparison: {
    total: count, passedBefore: count, lost: count, recovered: count,
    stillFailing: count, relapses: count, appended: count, appendedFailed: count,
  },
  failureTypes: reasons,
  summary: { total: count, passed: count, expectedNull: count, ...reasons, lost: count, relapses: count },
  status: s => s === 'PASS' || s === 'FAIL',
};

function check(ok) {
  if (!ok) throw new Error('Invalid receipt');
}
function project(input, spec) {
  if (typeof spec === 'function') {
    check(spec(input));
    return input;
  }
  check(input && typeof input === 'object' && !Array.isArray(input));
  const proto = Object.getPrototypeOf(input);
  check(proto === Object.prototype || proto === null);
  const keys = Object.keys(spec);
  check(Reflect.ownKeys(input).length === keys.length);
  const output = {};
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(input, key);
    check(field?.enumerable && Object.hasOwn(field, 'value'));
    output[key] = project(field.value, spec[key]);
  }
  return output;
}

export function validateReceipt(value) {
  const r = project(value, shape);
  const { baseComparison: b, failureTypes: f, summary: s } = r;
  const failed = r.total - r.passed;
  check(b.total > 0 && r.total === b.total + b.appended);
  check(r.status === (failed === 0 ? 'PASS' : 'FAIL'));
  check(r.recovered <= r.passed && failed === r.newRegressions + r.stillFailing);
  check(failed === f.unexpectedSource + f.missingSource + f.wrongSource);
  check(failed === b.lost + b.stillFailing + b.appendedFailed);
  check(b.total === b.passedBefore + b.recovered + b.stillFailing);
  check(b.appendedFailed <= b.appended && b.lost <= b.passedBefore);
  check(b.relapses <= b.lost && b.relapses <= r.stillFailing && b.lost - b.relapses <= r.newRegressions);
  check(s.total === r.total && s.passed === r.passed && s.lost === b.lost && s.relapses === b.relapses);
  check(Object.keys(reasons).every(key => s[key] === f[key]));
  check(s.expectedNull >= f.unexpectedSource && s.expectedNull <= r.total - f.missingSource - f.wrongSource);
  return r;
}
