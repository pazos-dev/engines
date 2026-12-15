import assert from "node:assert/strict";
import test from "node:test";

import { Company, CompanyError, CompanyId, Slug } from "../../dist/index.js";

function aCompany(props = {}) {
  return new Company({
    id: new CompanyId("c-1"),
    name: "Mi Estudio",
    slug: Slug.fromName("Mi Estudio"),
    ...props,
  });
}

test("a company is born active, with its name trimmed and its slug", () => {
  const company = aCompany({ name: "  Mi Estudio  " });

  assert.equal(company.status, "active");
  assert.ok(company.isActive);
  assert.equal(company.name, "Mi Estudio");
  assert.equal(company.slug.value, "mi-estudio");
});

test("a company name has to say something", () => {
  for (const name of ["", "   ", "a".repeat(121)]) {
    assert.throws(
      () => aCompany({ name }),
      (error) => {
        assert.ok(error instanceof CompanyError);
        assert.ok(
          ["InvalidCompanyNameError", "CompanyNameTooLongError"].includes(error.name),
          `unexpected error name ${error.name}`,
        );
        return true;
      },
    );
  }
});

test("suspending and reactivating returns a new company and leaves the original alone", () => {
  const active = aCompany();
  const suspended = active.suspend();

  assert.equal(suspended.status, "suspended");
  assert.equal(active.status, "active");
  assert.notEqual(suspended, active);
  assert.ok(suspended.id.equals(active.id));
  assert.equal(suspended.reactivate().status, "active");
});

test("archiving a company is terminal", () => {
  const archived = aCompany().archive();

  assert.ok(archived.isArchived);
  assert.equal(aCompany({ status: "suspended" }).archive().status, "archived");

  for (const transition of [
    () => archived.suspend(),
    () => archived.reactivate(),
    () => archived.archive(),
  ]) {
    assert.throws(transition, (error) => {
      assert.ok(error instanceof CompanyError);
      assert.equal(error.name, "CompanyTransitionError");
      assert.match(error.message, /archived/);
      return true;
    });
  }
});

test("a company is frozen", () => {
  const company = aCompany();
  assert.throws(() => {
    company.status = "archived";
  }, TypeError);
});

test("a status that is not one of the three is rejected instead of stored", () => {
  for (const status of ["zombie", null]) {
    assert.throws(
      () => aCompany({ status }),
      (error) => {
        assert.equal(error.name, "UnknownCompanyStatusError");
        return true;
      },
    );
  }
});

test("renaming returns a new company with the same slug and status, validated by the domain rule", () => {
  const original = aCompany({ name: "  Mi Estudio  " });
  const renamed = original.rename("  Nuevo Nombre  ");

  assert.equal(renamed.name, "Nuevo Nombre");
  assert.equal(original.name, "Mi Estudio");
  assert.ok(renamed.id.equals(original.id));
  assert.ok(renamed.slug.equals(original.slug));
  assert.equal(renamed.status, original.status);

  for (const name of ["", "   ", "a".repeat(121)]) {
    assert.throws(
      () => original.rename(name),
      (error) => {
        assert.ok(error instanceof CompanyError);
        assert.ok(
          ["InvalidCompanyNameError", "CompanyNameTooLongError"].includes(error.name),
          `unexpected error name ${error.name}`,
        );
        return true;
      },
    );
  }
});
