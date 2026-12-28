import test from "node:test";
import assert from "node:assert/strict";
import { DIRECTIONS, DirectionError, DirectionRules, DomainError } from "../../../dist/internal.js";

test("Direction: accepts only issued and received", () => {
  assert.deepEqual([...DIRECTIONS], ["issued", "received"]);
  assert.equal(Object.isFrozen(DIRECTIONS), true);
  assert.equal(DirectionRules.parse("issued"), "issued");
  assert.equal(DirectionRules.parse("received"), "received");
  assert.equal(DirectionRules.isDirection("issued"), true);
  assert.equal(DirectionRules.isDirection("received"), true);
  assert.equal(DirectionRules.isDirection("Returned"), false);
});

test("Direction: rejects values outside the direction union", () => {
  for (const invalid of ["", "Issued", "returned", "issued ", 1, null, undefined]) {
    assert.throws(
      () => DirectionRules.parse(invalid),
      (error) => {
        assert.ok(error instanceof DirectionError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidDirectionError");
        return true;
      },
      JSON.stringify(invalid),
    );
  }
});
