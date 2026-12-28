import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  CompanyScopeError,
  DomainError,
  PhysicalReference,
  Quantity,
} from "../../../dist/internal.js";

test("CompanyScope: keeps opaque company and optional actor without normalizing", () => {
  const scope = CompanyScope.from({ companyId: "  company-a  " });

  assert.equal(scope.companyId, "  company-a  ");
  assert.equal(scope.actorId, undefined);
  assert.equal(Object.isFrozen(scope), true);
  assert.deepEqual(scope.toJSON(), { companyId: "  company-a  " });
  assert.equal(CompanyScope.from(scope), scope);

  const withActor = new CompanyScope("company-a", " actor-1 ");

  assert.equal(withActor.actorId, " actor-1 ");
  assert.deepEqual(withActor.toJSON(), { companyId: "company-a", actorId: " actor-1 " });
  assert.equal(
    withActor.equals(CompanyScope.from({ companyId: "company-a", actorId: " actor-1 " })),
    true,
  );
  assert.equal(withActor.equals(scope), false);
});

test("CompanyScope: rejects missing or blank companies and invalid actors", () => {
  for (const value of ["", "   ", 7, null, undefined, {}]) {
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
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidCompanyIdError");
        return true;
      },
      JSON.stringify(value),
    );
  }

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

test("CompanyScope: business value objects do not carry company identity", () => {
  const quantity = Quantity.fromDecimal("1");
  const reference = PhysicalReference.from({ type: "serial", value: "A" });

  assert.equal("companyId" in quantity, false);
  assert.equal("companyId" in reference, false);
  assert.equal("companyId" in reference.toJSON(), false);
});
