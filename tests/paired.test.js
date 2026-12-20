import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "../src/evaluate.js";
import { compareReports } from "../src/paired.js";

const report = (...rows) =>
  evaluate(
    rows.map(([question, expected, actual, category]) => ({
      question,
      expected,
      actual,
      category,
    })),
  );

test("paired changes include correct abstentions and exclude changes between two errors", () => {
  const before = report(
    ["City?", 0, "2"],
    ["Goal?", "g", null],
    ["Pet?", null, null],
    ["Office?", "a", "b"],
    ["Drink?", "tea", "tea"],
    ["Role?", null, "engineer"],
  );
  const after = report(
    ["City?", " 0 ", 0],
    ["Goal?", "g", "g"],
    ["Pet?", null, "cat"],
    ["Office?", "a", "c"],
    ["Drink?", "tea", "tea"],
    ["Role?", null, null],
  );
  assert.deepEqual(compareReports(before, after), {
    total: 6,
    wins: 3,
    losses: 1,
    unchanged: 2,
    delta: 2 / 6,
    pValue: 0.625,
    changes: [
      {
        number: 1,
        question: "City?",
        expected: "0",
        before: "2",
        after: "0",
        won: true,
      },
      {
        number: 2,
        question: "Goal?",
        expected: "g",
        before: null,
        after: "g",
        won: true,
      },
      {
        number: 3,
        question: "Pet?",
        expected: null,
        before: null,
        after: "cat",
        won: false,
      },
      {
        number: 6,
        question: "Role?",
        expected: null,
        before: "engineer",
        after: null,
        won: true,
      },
    ],
  });
  const reverse = compareReports(after, before);
  assert.equal(reverse.wins, 1);
  assert.equal(reverse.losses, 3);
  assert.equal(reverse.delta, -2 / 6);
  assert.equal(reverse.pValue, 0.625);
});

test("unchanged reports need no categories and have p=1", () => {
  const data = report(["Question?", null, null]);
  assert.deepEqual(compareReports(data, data), {
    total: 1,
    wins: 0,
    losses: 0,
    unchanged: 1,
    delta: 0,
    pValue: 1,
    changes: [],
  });
});

test("repeated questions in different categories are distinct, including separator characters", () => {
  const data = report(
    ["Name?", null, null, "left"],
    ["Name?", null, null, "right"],
    ["a|b", null, null, "c"],
    ["b", null, null, "c|a"],
  );
  assert.equal(compareReports(data, data).unchanged, 4);
});

test("comparison rejects unaligned rows with localized errors", () => {
  const a = report(["Uno", null, null], ["Dos", 3, 3]);
  const errors = [
    [report(["Uno", null, null]), /number of cases/, /número de casos/],
    [report(["Dos", 3, 3], ["Uno", null, null]), /same order/, /mismo orden/],
    [report(["uno", null, null], ["Dos", 3, 3]), /same order/, /mismo orden/],
    [
      report(["Uno", null, null, "work"], ["Dos", 3, 3]),
      /categories/,
      /categorías/,
    ],
    [
      report(["Uno", null, null], ["Dos", "03", 3]),
      /Case 2.*expected/,
      /Caso 2.*esperada/,
    ],
    [report(["Uno", "null", null], ["Dos", 3, 3]), /expected/, /esperada/],
    [report(["  ", null, null], ["Dos", 3, 3]), /question/, /pregunta/],
    [report([undefined, null, null], ["Dos", 3, 3]), /question/, /pregunta/],
  ];
  for (const [b, en, es] of errors) {
    assert.throws(() => compareReports(a, b), en);
    assert.throws(() => compareReports(a, b, "es"), es);
  }
});

test("reject duplicate identities even if labels change or whitespace differs", () => {
  const data = report(
    ["Q", null, null, "sports"],
    [" Q ", 3, null, " sports "],
  );
  assert.throws(() => compareReports(data, data), /Case 2.*Duplicate/);
  assert.throws(() => compareReports(data, data, "es"), /Caso 2.*repetida/);
});

function paired(wins, losses) {
  const make = (after) =>
    evaluate(
      Array.from({ length: wins + losses }, (_, i) => ({
        question: "Q" + i,
        expected: "a",
        actual: i < wins === after ? "a" : "b",
      })),
    );
  return compareReports(make(false), make(true));
}

// References use 2 * sum(comb(n, k), k=0..min(w,l)) / 2^n, capped at 1.
test("exact two-sided probability covers ties, odd counts and skewed tails", () => {
  for (const [wins, losses, expected] of [
    [1, 0, 1],
    [5, 5, 1],
    [6, 5, 1],
    [0, 6, 0.03125],
    [22, 3, 5252 / 33554432],
    [22, 12, 0.12144948495551944],
    [80, 20, 1.1159089057251952e-9],
    [1100, 0, 0],
  ]) {
    const { pValue } = paired(wins, losses);
    assert.ok(
      Math.abs(pValue - expected) <= 1e-12 * expected,
      `${wins} / ${losses}: ${pValue}`,
    );
  }
});

test("100,000 discordant pairs retain a small nonzero binomial tail", () => {
  const result = paired(51000, 49000);
  assert.equal(result.changes.length, 100000);
  assert.equal(result.delta, 0.02);
  assert.ok(Math.abs(result.pValue / 2.588716038346898e-10 - 1) < 1e-12);
});
