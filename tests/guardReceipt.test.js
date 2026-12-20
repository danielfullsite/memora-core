import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReceipt } from '../src/guardReceipt.js';

const example = () => ({
  schema: 'memora-autopilot-case-v2', status: 'FAIL',
  gitBinding: {
    version: 1, revision: '1'.repeat(40), baseRevision: '2'.repeat(40),
    runnerSha256: 'e'.repeat(64), workerSha256: '0'.repeat(64),
  },
  baseObservationsSha256: 'a'.repeat(64), observationsSha256: 'b'.repeat(64),
  total: 2, passed: 1, newRegressions: 0, stillFailing: 1, recovered: 0,
  baseComparison: { total: 2, passedBefore: 1, lost: 1, recovered: 1, stillFailing: 0, relapses: 1, appended: 0, appendedFailed: 0 },
  failureTypes: { unexpectedSource: 1, missingSource: 0, wrongSource: 0 },
  summary: { total: 2, passed: 1, expectedNull: 1, unexpectedSource: 1, missingSource: 0, wrongSource: 0, lost: 1, relapses: 1 },
});
test('receipt preserves the simultaneous loss and fix, isolated from the caller', () => {
  const original = example();
  const output = validateReceipt(original);
  original.summary.unexpectedSource = 0;
  assert.deepEqual(output, example());
  assert.deepEqual(validateReceipt(JSON.parse(JSON.stringify(output))), example());
});
test('receipt allows exact appended and passing counts', () => {
  const r = example();
  Object.assign(r, { total: 3, passed: 3, stillFailing: 0, status: 'PASS' });
  Object.assign(r.baseComparison, { appended: 1, lost: 0, relapses: 0 });
  r.failureTypes.unexpectedSource = 0;
  Object.assign(r.summary, { total: 3, passed: 3, lost: 0, relapses: 0, unexpectedSource: 0 });
  assert.deepEqual(validateReceipt(r), r);
});
test('receipt rejects extra data, malformed bindings and inconsistent rollups', () => {
  for (const change of [
    r => r.note = 'private',
    r => r.gitBinding.note = '',
    r => r.gitBinding.revision = 'a'.repeat(39),
    r => r.observationsSha256 = 'X'.repeat(64),
    r => delete r.summary.expectedNull,
    r => r.summary.expectedNull = 0,
    r => r.summary.expectedNull = 3,
    r => r.summary.expectedNull = '1',
    r => r.summary.lost = 0,
    r => r.passed = 1.5,
    r => r.passed = NaN,
    r => r.baseComparison.recovered = -1,
    r => r.total = 2001,
    r => r.status = 'PASS',
    r => r.recovered = 2,
    r => r.summary.relapses = r.baseComparison.relapses = 0,
    r => r.baseComparison.appendedFailed = 1,
    r => r.failureTypes.missingSource = 1,
    r => r.failureTypes = [],
    r => Object.setPrototypeOf(r, { private: true }),
    r => r[Symbol()] = true,
    r => Object.defineProperty(r, 'status', { get(){ throw Error('must not execute'); } }),
  ]) {
    const r = example();
    change(r);
    assert.throws(() => validateReceipt(r), /^Error: Invalid receipt$/);
  }
  for (const bad of [null, undefined, 0, [], {}, '']) assert.throws(() => validateReceipt(bad));
});
