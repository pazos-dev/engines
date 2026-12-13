import assert from "node:assert/strict";
import test from "node:test";

import { DomainError } from "../../dist/index.js";

test("a domain error keeps its message and names itself after the class", () => {
  class IdentityFailure extends DomainError {}

  const error = new IdentityFailure("la compania no tiene owner activo");

  assert.equal(error.message, "la compania no tiene owner activo");
  assert.equal(error.name, "IdentityFailure");
  assert.ok(error instanceof DomainError);
  assert.ok(error instanceof Error);
});

test("a named constructor can override the name without a class per case", () => {
  class MembershipError extends DomainError {
    static lastOwner() {
      return new MembershipError("la compania quedaria sin owner activo", "LastOwnerError");
    }
  }

  const error = MembershipError.lastOwner();

  assert.equal(error.name, "LastOwnerError");
  assert.ok(error instanceof MembershipError);
});
