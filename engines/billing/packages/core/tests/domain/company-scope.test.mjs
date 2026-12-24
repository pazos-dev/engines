import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope, CompanyScopeError, DomainError } from "../../dist/index.js";

test("CompanyScope: normalizes and freezes an opaque company and optional actor", () => {
  const scope = CompanyScope.from({ companyId: "  company-a  " });

  assert.equal(scope.companyId, "company-a");
  assert.equal(scope.actorId, undefined);
  assert.equal(Object.isFrozen(scope), true);
  assert.deepEqual(scope.toJSON(), { companyId: "company-a" });

  const withActor = new CompanyScope("company-a", " actor-1 ");

  assert.equal(withActor.actorId, "actor-1");
  assert.deepEqual(withActor.toJSON(), { companyId: "company-a", actorId: "actor-1" });
  assert.equal(
    withActor.equals(CompanyScope.from({ companyId: "company-a", actorId: "actor-1" })),
    true,
  );
  assert.equal(withActor.equals(scope), false);
});

test("CompanyScope: rejects invalid company ids with a named domain error", () => {
  for (const value of ["", "   ", 7, null, undefined]) {
    assert.throws(
      () => CompanyScope.from({ companyId: value }),
      (error) => {
        assert.ok(error instanceof CompanyScopeError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidCompanyIdError");
        return true;
      },
      JSON.stringify(value),
    );
  }

  for (const value of [null, [], "company-a"]) {
    assert.throws(
      () => CompanyScope.from(value),
      (error) => {
        assert.ok(error instanceof CompanyScopeError);
        assert.equal(error.name, "InvalidCompanyIdError");
        return true;
      },
      JSON.stringify(value),
    );
  }
});

test("CompanyScope: rejects invalid actor ids with a named domain error", () => {
  for (const actorId of ["", "   ", 7, null]) {
    assert.throws(
      () => CompanyScope.from({ companyId: "company-a", actorId }),
      (error) => {
        assert.ok(error instanceof CompanyScopeError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidActorIdError");
        return true;
      },
      JSON.stringify(actorId),
    );
  }
});
