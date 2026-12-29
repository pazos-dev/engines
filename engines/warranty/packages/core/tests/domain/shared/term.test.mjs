import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, InstantRules, Term, TermError } from "../../../dist/internal.js";

function assertTermError(error, name) {
  assert.ok(error instanceof TermError, `expected TermError, got ${error?.name}`);
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

test("Term: adds exact UTC days preserving the time of day", () => {
  const start = new Date("2024-02-28T23:30:15.250Z");
  const end = new Term(1, "day").endsAt(start);

  assert.equal(end.toISOString(), "2024-02-29T23:30:15.250Z");
  assert.notEqual(end, start);
  assert.equal(start.toISOString(), "2024-02-28T23:30:15.250Z");

  assert.equal(
    new Term(2, "day").endsAt(new Date("2023-02-28T00:00:00.000Z")).toISOString(),
    "2023-03-02T00:00:00.000Z",
  );
});

test("Term: clamps month and year additions to the last valid UTC day", () => {
  assert.equal(
    new Term(1, "month").endsAt(new Date("2024-01-31T10:20:30.400Z")).toISOString(),
    "2024-02-29T10:20:30.400Z",
  );
  assert.equal(
    new Term(1, "month").endsAt(new Date("2023-01-31T10:20:30.400Z")).toISOString(),
    "2023-02-28T10:20:30.400Z",
  );
  assert.equal(
    new Term(1, "month").endsAt(new Date("2024-03-31T00:00:00.000Z")).toISOString(),
    "2024-04-30T00:00:00.000Z",
  );
  assert.equal(
    new Term(2, "month").endsAt(new Date("2024-12-31T00:00:00.000Z")).toISOString(),
    "2025-02-28T00:00:00.000Z",
  );
  assert.equal(
    new Term(13, "month").endsAt(new Date("2024-01-31T00:00:00.000Z")).toISOString(),
    "2025-02-28T00:00:00.000Z",
  );
  assert.equal(
    new Term(1, "year").endsAt(new Date("2024-02-29T12:00:00.000Z")).toISOString(),
    "2025-02-28T12:00:00.000Z",
  );
  assert.equal(
    new Term(4, "year").endsAt(new Date("2024-02-29T12:00:00.000Z")).toISOString(),
    "2028-02-29T12:00:00.000Z",
  );
});

test("Term: is immutable and compares by length and unit", () => {
  const term = new Term(12, "month");

  assert.equal(term.length, 12);
  assert.equal(term.unit, "month");
  assert.equal(Object.isFrozen(term), true);
  assert.equal(term.equals(new Term(12, "month")), true);
  assert.equal(term.equals(new Term(12, "day")), false);
  assert.deepEqual(term.toJSON(), { length: 12, unit: "month" });
});

test("Term: rejects invalid lengths, units, start instants and overflow", () => {
  for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
    assert.throws(
      () => new Term(invalid, "day"),
      (error) => assertTermError(error, "InvalidTermLengthError"),
      String(invalid),
    );
  }

  for (const invalid of ["week", "", "DAY", null, undefined]) {
    assert.throws(
      () => new Term(1, invalid),
      (error) => assertTermError(error, "InvalidTermUnitError"),
      String(invalid),
    );
  }

  for (const invalid of [new Date("invalid"), "2024-01-01T00:00:00.000Z", null]) {
    assert.throws(
      () => new Term(1, "day").endsAt(invalid),
      (error) => assertTermError(error, "InvalidTermStartError"),
      String(invalid),
    );
  }

  assert.throws(
    () => new Term(300000, "year").endsAt(new Date("2024-01-31T00:00:00.000Z")),
    (error) => assertTermError(error, "TermOverflowError"),
  );
  assert.throws(
    () => new Term(Number.MAX_SAFE_INTEGER, "day").endsAt(new Date("2024-01-31T00:00:00.000Z")),
    (error) => assertTermError(error, "TermOverflowError"),
  );
});

test("InstantRules: validates explicit UTC instants without reading the clock", () => {
  const date = new Date("2024-01-31T10:20:30.400Z");

  assert.equal(InstantRules.isInstant(date), true);
  assert.equal(InstantRules.isInstant(new Date("invalid")), false);
  assert.equal(InstantRules.isInstant("2024-01-31T10:20:30.400Z"), false);
  assert.equal(InstantRules.toIsoInstant(date), "2024-01-31T10:20:30.400Z");
  assert.equal(InstantRules.toIsoInstant(new Date("invalid")), null);
  assert.equal(InstantRules.toUtcDate(date), "2024-01-31");

  const copy = InstantRules.requireInstant(date, TermError.invalidStart);
  assert.notEqual(copy, date);
  copy.setUTCFullYear(1999);
  assert.equal(date.toISOString(), "2024-01-31T10:20:30.400Z");
});
