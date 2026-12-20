import test from "node:test";
import assert from "node:assert/strict";
import { DomainError, PriceList, PriceListError, PricingError } from "../../dist/index.js";

function assertPricingError(error, ErrorClass, name, code) {
  assert.ok(error instanceof DomainError, `expected DomainError, got ${error?.name}`);
  assert.ok(error instanceof PricingError, `expected PricingError, got ${error?.name}`);
  assert.ok(error instanceof ErrorClass, `expected ${ErrorClass.name}, got ${error?.name}`);
  assert.equal(error.name, name);
  assert.equal(error.code, code);
  return true;
}

test("PriceList: creates an immutable active list by default", () => {
  const list = PriceList.create({ id: "list-1", name: "  Mostrador  " });

  assert.equal(list.id, "list-1");
  assert.equal(list.name, "Mostrador");
  assert.equal(list.active, true);
  assert.equal(Object.isFrozen(list), true);

  const inactive = PriceList.create({ id: "list-2", name: "Mayorista", active: false });
  assert.equal(inactive.active, false);
});

test("PriceList: rename, activate and deactivate return new immutable lists", () => {
  const list = PriceList.create({ id: "list-1", name: "Mostrador" });

  const renamed = list.rename("  Salón  ");
  const deactivated = renamed.deactivate();
  const activated = deactivated.activate();

  assert.equal(renamed.name, "Salón");
  assert.equal(renamed.active, true);
  assert.equal(deactivated.active, false);
  assert.equal(activated.active, true);
  assert.equal(list.name, "Mostrador");
  assert.equal(list.active, true);
  assert.equal(deactivated.name, "Salón");
  assert.equal(activated.name, "Salón");
  assert.equal(Object.isFrozen(renamed), true);
  assert.equal(Object.isFrozen(deactivated), true);
  assert.equal(Object.isFrozen(activated), true);
});

test("PriceList: rejects malformed props and names", () => {
  const cases = [
    null,
    [],
    { id: "", name: "Mostrador" },
    { id: " list-1 ", name: "Mostrador" },
    { id: 10, name: "Mostrador" },
    { id: "list-1", name: "   " },
    { id: "list-1", name: 7 },
    { id: "list-1", name: "Mostrador", active: "yes" },
  ];

  for (const props of cases) {
    assert.throws(
      () => PriceList.create(props),
      (error) =>
        assertPricingError(error, PriceListError, "InvalidPriceListError", "INVALID_PRICE_LIST"),
      JSON.stringify(props),
    );
  }

  const list = PriceList.create({ id: "list-1", name: "Mostrador" });
  for (const invalid of ["", "   ", null, 8]) {
    assert.throws(
      () => list.rename(invalid),
      (error) =>
        assertPricingError(error, PriceListError, "InvalidPriceListError", "INVALID_PRICE_LIST"),
      JSON.stringify(invalid),
    );
  }
});

test("PriceList: inactive lists reject new price mutations while active ones pass", () => {
  const active = PriceList.create({ id: "list-1", name: "Mostrador" });
  assert.equal(active.assertActive(), undefined);

  const inactive = active.deactivate();
  assert.throws(
    () => inactive.assertActive(),
    (error) =>
      assertPricingError(error, PriceListError, "PriceListInactiveError", "PRICE_LIST_INACTIVE"),
  );
  assert.equal(inactive.id, "list-1");
});
