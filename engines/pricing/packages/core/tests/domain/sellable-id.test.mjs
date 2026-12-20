import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, PricingError, SellableId, SellableIdError } from "../../dist/index.js";

function assertPricingError(error, ErrorClass, name, code) {
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.ok(error instanceof PricingError, `expected PricingError, got ${error?.name}`);
  assert.ok(error instanceof ErrorClass, `expected ${ErrorClass.name}, got ${error?.name}`);
  assert.equal(error.name, name);
  assert.equal(error.code, code);
  return true;
}

test("SellableId: keeps an opaque id and compares by value", () => {
  const id = SellableId.from("variant-42");

  assert.equal(id.value, "variant-42");
  assert.equal(id.toJSON(), "variant-42");
  assert.equal(id.equals(SellableId.from("variant-42")), true);
  assert.equal(id.equals(SellableId.from("variant-43")), false);
  assert.equal(Object.isFrozen(id), true);
});

test("SellableId: rejects empty, padded and non-string values", () => {
  for (const invalid of ["", " variant-42 ", "variant-42 ", 42, null, undefined, {}]) {
    assert.throws(
      () => SellableId.from(invalid),
      (error) =>
        assertPricingError(error, SellableIdError, "InvalidSellableIdError", "INVALID_SELLABLE_ID"),
      JSON.stringify(invalid),
    );
  }
});
