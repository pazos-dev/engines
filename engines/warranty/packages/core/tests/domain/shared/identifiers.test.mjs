import test from "node:test";
import assert from "node:assert/strict";
import {
  AssignmentId,
  AssignmentIdError,
  ClaimId,
  ClaimIdError,
  CounterpartyId,
  CounterpartyIdError,
  DomainError,
  GrantId,
  GrantIdError,
  PolicyId,
  PolicyIdError,
  SellableId,
  SellableIdError,
  UnitId,
  UnitIdError,
} from "../../../dist/internal.js";

const IDENTIFIERS = [
  [PolicyId, PolicyIdError, "InvalidPolicyIdError"],
  [AssignmentId, AssignmentIdError, "InvalidAssignmentIdError"],
  [GrantId, GrantIdError, "InvalidGrantIdError"],
  [ClaimId, ClaimIdError, "InvalidClaimIdError"],
  [SellableId, SellableIdError, "InvalidSellableIdError"],
  [CounterpartyId, CounterpartyIdError, "InvalidCounterpartyIdError"],
  [UnitId, UnitIdError, "InvalidUnitIdError"],
];

test("Opaque ids: keep values verbatim without normalization and compare by value", () => {
  for (const [IdClass] of IDENTIFIERS) {
    const raw = "  Case-Sensitive-ID  ";
    const id = IdClass.from(raw);

    assert.equal(id.value, raw);
    assert.equal(id.toJSON(), raw);
    assert.equal(IdClass.from(raw).equals(id), true);
    assert.equal(IdClass.from(`${raw}-other`).equals(id), false);
    assert.equal(Object.isFrozen(id), true);
  }
});

test("Opaque ids: reject empty, blank and non-string values with their concept error", () => {
  for (const [IdClass, ErrorClass, name] of IDENTIFIERS) {
    for (const invalid of ["", "   ", null, undefined, 42, {}]) {
      assert.throws(
        () => IdClass.from(invalid),
        (error) => {
          assert.ok(error instanceof ErrorClass, `expected ${ErrorClass.name}, got ${error?.name}`);
          assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
          assert.equal(error.name, name);
          return true;
        },
        JSON.stringify(invalid),
      );
    }
  }
});
