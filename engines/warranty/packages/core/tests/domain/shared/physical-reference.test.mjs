import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, PhysicalReference, PhysicalReferenceError } from "../../../dist/internal.js";

function assertReferenceError(error, name) {
  assert.ok(
    error instanceof PhysicalReferenceError,
    `expected PhysicalReferenceError, got ${error?.name}`,
  );
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

test("PhysicalReference: keeps opaque data from a defensive frozen snapshot", () => {
  const input = { type: "serial", value: "  AbC-123/xyz  ", extra: "ignored" };
  const reference = PhysicalReference.from(input);

  input.type = "imei";
  input.value = "changed";

  assert.equal(reference.type, "serial");
  assert.equal(reference.value, "  AbC-123/xyz  ");
  assert.equal(Object.isFrozen(reference), true);
  assert.deepEqual(reference.toJSON(), { type: "serial", value: "  AbC-123/xyz  " });
  assert.equal(
    reference.equals(PhysicalReference.from({ type: "serial", value: "  AbC-123/xyz  " })),
    true,
  );
  assert.equal(
    reference.equals(PhysicalReference.from({ type: "imei", value: "  AbC-123/xyz  " })),
    false,
  );
  assert.equal(PhysicalReference.from(reference), reference);

  const direct = new PhysicalReference({ type: "free type!", value: "value with spaces" });
  assert.equal(direct.type, "free type!");
  assert.equal(direct.value, "value with spaces");
  assert.equal(Object.isFrozen(direct), true);
});

test("PhysicalReference: rejects missing or blank fields and non-object values", () => {
  for (const invalid of [null, undefined, [], "serial"]) {
    assert.throws(
      () => PhysicalReference.from(invalid),
      (error) => assertReferenceError(error, "InvalidPhysicalReferenceError"),
      JSON.stringify(invalid),
    );
  }

  for (const invalid of [
    {},
    { type: "", value: "A" },
    { type: "   ", value: "A" },
    { type: 1, value: "A" },
  ]) {
    assert.throws(
      () => PhysicalReference.from(invalid),
      (error) => assertReferenceError(error, "InvalidPhysicalReferenceTypeError"),
      JSON.stringify(invalid),
    );
  }

  for (const invalid of [
    { type: "serial" },
    { type: "serial", value: "" },
    { type: "serial", value: "   " },
    { type: "serial", value: 2 },
  ]) {
    assert.throws(
      () => PhysicalReference.from(invalid),
      (error) => assertReferenceError(error, "InvalidPhysicalReferenceValueError"),
      JSON.stringify(invalid),
    );
  }
});
