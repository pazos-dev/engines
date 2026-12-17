import test from "node:test";
import assert from "node:assert/strict";

import { Decimal, MoneyError } from "../dist/index.js";

function assertErrorCode(code) {
  return (error) => {
    assert.ok(error instanceof MoneyError, `expected MoneyError, got ${error?.name}`);
    assert.equal(error.code, code);
    return true;
  };
}

test("D01: fromDecimal keeps the literal scale on the way back", () => {
  for (const literal of ["0", "3", "-1.5", "0.210", "10.25", "9007199254740993.01"]) {
    assert.equal(Decimal.fromDecimal(literal).toDecimal(), literal);
  }
  assert.equal(Decimal.fromDecimal("-0.00").toDecimal(), "0.00");
});

test("D02: invalid literals and non-strings are rejected with INVALID_DECIMAL", () => {
  for (const value of [NaN, Infinity, 1, 1.5, null, undefined, {}, [], true, ""]) {
    assert.throws(
      () => Decimal.fromDecimal(value),
      assertErrorCode("INVALID_DECIMAL"),
      `value: ${String(value)}`,
    );
  }

  for (const value of [
    "+1",
    "01",
    ".5",
    "1.",
    "1,5",
    "1e3",
    " 1",
    "1 ",
    "1.2.3",
    "--1",
    "- 1",
    "0x10",
    "0.0000000000001",
  ]) {
    assert.throws(
      () => Decimal.fromDecimal(value),
      assertErrorCode("INVALID_DECIMAL"),
      `value: ${value}`,
    );
  }
});

test("D03: addition and subtraction align scales and stay exact", () => {
  assert.equal(Decimal.fromDecimal("0.1").add(Decimal.fromDecimal("0.02")).toDecimal(), "0.12");
  assert.equal(
    Decimal.fromDecimal("1.5").subtract(Decimal.fromDecimal("2.25")).toDecimal(),
    "-0.75",
  );
  assert.equal(
    Decimal.fromDecimal("9007199254740993.01").add(Decimal.fromDecimal("0.09")).toDecimal(),
    "9007199254740993.10",
  );
});

test("D04: multiplication is exact up to the 12 decimal cap", () => {
  assert.equal(
    Decimal.fromDecimal("0.21").multiply(Decimal.fromDecimal("3.5")).toDecimal(),
    "0.735",
  );
  assert.equal(Decimal.fromDecimal("1.5").multiply(Decimal.fromDecimal("2")).toDecimal(), "3.0");
  assert.throws(
    () => Decimal.fromDecimal("0.000000000001").multiply(Decimal.fromDecimal("0.1")),
    assertErrorCode("INVALID_DECIMAL"),
  );
});

test("D05: division rounds once with each mode and keeps the sign symmetric", () => {
  const one = Decimal.fromDecimal("1");
  const two = Decimal.fromDecimal("2");
  const three = Decimal.fromDecimal("3");

  assert.equal(one.divide(two, 0, "HALF_UP").toDecimal(), "1");
  assert.equal(one.divide(two, 0, "HALF_EVEN").toDecimal(), "0");
  assert.equal(one.divide(two, 0, "DOWN").toDecimal(), "0");
  assert.equal(Decimal.fromDecimal("-1").divide(two, 0, "HALF_UP").toDecimal(), "-1");
  assert.equal(Decimal.fromDecimal("-1").divide(two, 0, "DOWN").toDecimal(), "0");
  assert.equal(three.divide(two, 0, "HALF_EVEN").toDecimal(), "2");
  assert.equal(one.divide(three, 2).toDecimal(), "0.33");
  assert.equal(Decimal.fromDecimal("2").divide(three, 2).toDecimal(), "0.67");
});

test("D06: zero divisor, out-of-range target scale, unknown mode and non-Decimal operands are rejected", () => {
  const one = Decimal.fromDecimal("1");

  assert.throws(() => one.divide(Decimal.fromDecimal("0"), 2), assertErrorCode("DIVISION_BY_ZERO"));
  assert.throws(() => one.divide(Decimal.fromDecimal("2"), -1), assertErrorCode("INVALID_DECIMAL"));
  assert.throws(() => one.divide(Decimal.fromDecimal("2"), 13), assertErrorCode("INVALID_DECIMAL"));
  assert.throws(
    () => one.divide(Decimal.fromDecimal("2"), 2, "CEILING"),
    assertErrorCode("INVALID_ROUNDING_MODE"),
  );
  assert.throws(() => one.add("1"), assertErrorCode("INVALID_DECIMAL"));
  assert.throws(() => one.round(1.5), assertErrorCode("INVALID_DECIMAL"));
});

test("D07: round resolves ties by mode and pads zeros when scaling up", () => {
  assert.equal(Decimal.fromDecimal("2.5").round(0, "HALF_UP").toDecimal(), "3");
  assert.equal(Decimal.fromDecimal("2.5").round(0, "HALF_EVEN").toDecimal(), "2");
  assert.equal(Decimal.fromDecimal("2.5").round(0, "DOWN").toDecimal(), "2");
  assert.equal(Decimal.fromDecimal("-2.5").round(0, "HALF_UP").toDecimal(), "-3");
  assert.equal(Decimal.fromDecimal("1.5").round(3).toDecimal(), "1.500");
});

test("D08: equals compares value, compare orders and negate flips the sign", () => {
  const tenth = Decimal.fromDecimal("0.10");
  const tenthShort = Decimal.fromDecimal("0.1");

  assert.equal(tenth.equals(tenthShort), true);
  assert.equal(tenth.compare(tenthShort), 0);
  assert.equal(tenthShort.compare(Decimal.fromDecimal("0.2")), -1);
  assert.equal(Decimal.fromDecimal("0.2").compare(tenthShort), 1);
  assert.equal(tenthShort.negate().toDecimal(), "-0.1");
});

test("D09: operations do not mutate their operands", () => {
  const left = Decimal.fromDecimal("0.10");
  const right = Decimal.fromDecimal("0.20");
  const sum = left.add(right);

  assert.notEqual(sum, left);
  assert.equal(left.toDecimal(), "0.10");
  assert.equal(right.toDecimal(), "0.20");
  assert.equal(sum.toDecimal(), "0.30");
});

test("D10: bigint-sized coefficients keep exact decimal arithmetic", () => {
  const large = Decimal.fromDecimal("9007199254740993.01");

  assert.equal(large.add(Decimal.fromDecimal("0.99")).toDecimal(), "9007199254740994.00");
  assert.equal(large.multiply(Decimal.fromDecimal("2")).toDecimal(), "18014398509481986.02");
});
