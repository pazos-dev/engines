import test from "node:test";
import assert from "node:assert/strict";

import { Currency, MoneyError } from "../dist/index.js";

function assertErrorCode(code) {
  return (error) => {
    assert.ok(error instanceof MoneyError, `expected MoneyError, got ${error?.name}`);
    assert.equal(error.code, code);
    return true;
  };
}

test("M05: an ISO code with a scale other than the official one is rejected", () => {
  assert.throws(() => Currency.create("UYU", 0), assertErrorCode("INVALID_CURRENCY"));
  assert.throws(() => Currency.create("UYU", 3), assertErrorCode("INVALID_CURRENCY"));
});

test("M10: negative, fractional or out-of-range scales are rejected", () => {
  for (const scale of [-1, 2.5, 7, NaN, Infinity]) {
    assert.throws(
      () => Currency.create("UYU", scale),
      assertErrorCode("INVALID_CURRENCY"),
      `scale: ${String(scale)}`,
    );
  }
});

test("currency validation rejects malformed codes", () => {
  for (const code of ["uyu", "US", "USDX", "U U", "12A", "", "ÜYU"]) {
    assert.throws(
      () => Currency.create(code, 2),
      assertErrorCode("INVALID_CURRENCY"),
      `code: ${code}`,
    );
  }
});

test("currency JSON reconstruction validates unknown data", () => {
  assert.deepEqual(Currency.fromJSON({ code: "UYU", scale: 2 }).toJSON(), {
    code: "UYU",
    scale: 2,
  });

  for (const value of [
    null,
    undefined,
    {},
    { code: "UYU" },
    { code: "uyu", scale: 2 },
    { code: "UYU", scale: "2" },
  ]) {
    assert.throws(() => Currency.fromJSON(value), assertErrorCode("INVALID_CURRENCY"));
  }
});
