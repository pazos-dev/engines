import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError,
  FiscalAddress,
  FiscalIdentification,
  Party,
  PartyError,
  PartyId,
  foldPartyName,
} from "../../dist/index.js";

function ci(value = "12345672") {
  return FiscalIdentification.create({ type: "CI", value });
}

function rut(value = "211003420017") {
  return FiscalIdentification.create({ type: "RUT", value });
}

function address(overrides = {}) {
  return FiscalAddress.create({
    line1: "Av. 18 de Julio 1234",
    city: "Montevideo",
    country: "UY",
    isPrimary: true,
    ...overrides,
  });
}

function props(overrides = {}) {
  return {
    id: PartyId.from("party-1"),
    kind: "person",
    name: "Ana Pérez",
    taxId: ci(),
    addresses: [address()],
    roles: ["customer"],
    active: true,
    ...overrides,
  };
}

function assertNamedError(error, base, name) {
  assert.ok(error instanceof base, `expected ${name}, got ${error?.name}`);
  assert.equal(error.name, name);
  return true;
}

test("FiscalIdentification: normalizes separators and accepts valid RUT and CI", () => {
  const rutId = rut("21.100.342.001-7");
  assert.equal(rutId.type, "RUT");
  assert.equal(rutId.value, "211003420017");
  assert.deepEqual(rutId.toJSON(), { type: "RUT", value: "211003420017" });
  assert.equal(rutId.equals(rut()), true);

  const ciId = ci("1.234.567-2");
  assert.equal(ciId.type, "CI");
  assert.equal(ciId.value, "12345672");
  assert.equal(ciId.equals(FiscalIdentification.fromJSON({ type: "ci", value: "12345672" })), true);
  assert.equal(Object.isFrozen(ciId), true);
  assert.equal(Object.isFrozen(ciId.toJSON()), true);
});

test("foldPartyName: lowercases and strips diacritics for search", () => {
  assert.equal(foldPartyName("  ÁLVARO Muñoz Pérez "), "alvaro munoz perez");
  assert.equal(foldPartyName("A\u0301lvaro"), "alvaro");
  assert.equal(foldPartyName("Acme S.A."), "acme s.a.");
});

test("FiscalIdentification: rejects bad check digits, formats and types", () => {
  const cases = [
    { type: "RUT", value: "211003420018" },
    { type: "RUT", value: "300000000000" },
    { type: "CI", value: "12345673" },
    { type: "CI", value: "123456789" },
    { type: "DNI", value: "12345672" },
    { type: "CI", value: "12a45672" },
    { type: "CI", value: "" },
    { type: "CI", value: "0" },
    { type: "RUT", value: "000000000000" },
    { type: "CI", value: 12345672 },
    null,
  ];

  for (const input of cases) {
    assert.throws(
      () => FiscalIdentification.create(input),
      (error) => assertNamedError(error, PartyError, "InvalidFiscalIdError"),
      JSON.stringify(input),
    );
  }

  assert.throws(
    () => rut("211003420018"),
    (error) => assertNamedError(error, DomainError, "InvalidFiscalIdError"),
  );
});

test("FiscalAddress: normalizes country and rejects invalid fields", () => {
  const full = FiscalAddress.create({
    line1: " Av. Italia 1234 ",
    line2: "Piso 3",
    city: "Montevideo",
    region: "Montevideo",
    postalCode: "11300",
    country: "uy",
    isPrimary: false,
  });

  assert.equal(full.line1, "Av. Italia 1234");
  assert.equal(full.country, "UY");
  assert.deepEqual(full.toJSON(), {
    line1: "Av. Italia 1234",
    line2: "Piso 3",
    city: "Montevideo",
    region: "Montevideo",
    postalCode: "11300",
    country: "UY",
    isPrimary: false,
  });
  assert.deepEqual(address().toJSON(), {
    line1: "Av. 18 de Julio 1234",
    city: "Montevideo",
    country: "UY",
    isPrimary: true,
  });
  assert.equal(full.equals(FiscalAddress.fromJSON(full.toJSON())), true);

  const invalid = [
    { city: "Montevideo", country: "UY", isPrimary: true },
    { line1: "  ", city: "Montevideo", country: "UY", isPrimary: true },
    { line1: "Calle 1", city: "", country: "UY", isPrimary: true },
    { line1: "Calle 1", city: "Montevideo", country: "URU", isPrimary: true },
    { line1: "Calle 1", city: "Montevideo", country: "ZZ", isPrimary: true },
    { line1: "Calle 1", city: "Montevideo", country: "UY", isPrimary: "yes" },
    { line1: "Calle 1", line2: "", city: "Montevideo", country: "UY", isPrimary: true },
    null,
  ];
  for (const input of invalid) {
    assert.throws(
      () => FiscalAddress.create(input),
      (error) => assertNamedError(error, PartyError, "InvalidAddressError"),
    );
  }
});

test("Party: builds an immutable party with canonical roles and primary address", () => {
  const party = Party.create(
    props({
      kind: "company",
      name: "  Acme S.A.  ",
      taxId: rut(),
      addresses: [address({ isPrimary: false, line1: "Sucursal" }), address()],
      taxCondition: "responsable-inscripto",
      contactEmail: "cuentas@acme.uy",
      contactPhone: "+598 2400 0000",
      roles: ["supplier", "customer"],
      defaultPriceListId: "list-1",
    }),
  );

  assert.equal(party.id.value, "party-1");
  assert.equal(party.name, "Acme S.A.");
  assert.deepEqual(party.roles, ["customer", "supplier"]);
  assert.equal(party.hasRole("customer"), true);
  assert.equal(party.hasRole("supplier"), true);
  assert.equal(party.addresses.length, 2);
  assert.equal(party.addresses[1].isPrimary, true);
  assert.equal(Object.isFrozen(party), true);
  assert.equal(Object.isFrozen(party.roles), true);
  assert.equal(Object.isFrozen(party.addresses), true);
});

test("Party: rejects missing roles, bad data and multiple primary addresses", () => {
  const cases = [
    [{ roles: [] }, "InvalidPartyRolesError"],
    [{ roles: ["customer", "customer"] }, "InvalidPartyRolesError"],
    [{ roles: ["admin"] }, "InvalidPartyRolesError"],
    [{ name: "   " }, "InvalidPartyError"],
    [{ kind: "robot" }, "InvalidPartyError"],
    [{ active: "yes" }, "InvalidPartyError"],
    [{ contactEmail: "no-es-email" }, "InvalidPartyError"],
    [{ contactPhone: "abc" }, "InvalidPartyError"],
    [{ taxCondition: "" }, "InvalidPartyError"],
    [{ taxId: { type: "CI", value: "12345672" } }, "InvalidPartyError"],
    [{ addresses: [] }, "InvalidAddressError"],
    [{ addresses: [address(), address()] }, "InvalidAddressError"],
    [{ addresses: [address({ isPrimary: false })] }, "InvalidAddressError"],
  ];

  for (const [overrides, name] of cases) {
    assert.throws(
      () => Party.create(props(overrides)),
      (error) => assertNamedError(error, PartyError, name),
      JSON.stringify(overrides),
    );
  }
});

test("Party: updates return new instances and never rewrite an existing snapshot", () => {
  const party = Party.create(
    props({
      taxCondition: "exento",
      contactEmail: "ana@example.com",
      defaultPriceListId: "list-1",
    }),
  );
  const snapshot = party.snapshot();

  assert.deepEqual(Object.keys(snapshot).toSorted(), [
    "fiscalAddress",
    "kind",
    "name",
    "partyId",
    "taxCondition",
    "taxId",
  ]);
  assert.equal(snapshot.fiscalAddress.isPrimary, true);
  assert.equal(Object.isFrozen(snapshot), true);

  const deactivated = party.withActive(false);
  const onlyCustomer = deactivated.withRoles(["customer"]);
  const updated = party.update({
    name: "Ana Pérez López",
    taxCondition: null,
    contactEmail: null,
    contactPhone: "+598 2400 0000",
    defaultPriceListId: "list-2",
    addresses: [address({ city: "Colonia", isPrimary: true })],
  });

  assert.equal(party.active, true);
  assert.equal(deactivated.active, false);
  assert.equal(onlyCustomer.active, false);
  assert.equal(updated.name, "Ana Pérez López");
  assert.equal(updated.taxCondition, undefined);
  assert.equal(updated.contactEmail, undefined);
  assert.equal(updated.contactPhone, "+598 2400 0000");
  assert.equal(updated.defaultPriceListId, "list-2");
  assert.equal(updated.addresses[0].city, "Colonia");

  assert.equal(snapshot.name, "Ana Pérez");
  assert.equal(snapshot.fiscalAddress.city, "Montevideo");
  assert.equal(snapshot.taxCondition, "exento");
  // Se actualiza con un cambio de role sin tocar los datos anteriores.
  assert.equal(
    Object.keys(party.withRoles(["supplier"]).snapshot()).includes("taxCondition"),
    true,
  );
  assert.equal("taxCondition" in updated.snapshot(), false);
});

test("PartyId: keeps an opaque non-empty id", () => {
  const id = PartyId.from("party-1");

  assert.equal(id.value, "party-1");
  assert.equal(id.toJSON(), "party-1");
  assert.equal(id.equals(PartyId.from("party-1")), true);
  assert.equal(id.equals(PartyId.from("party-2")), false);

  for (const invalid of ["", " party-1 ", 5, null, undefined]) {
    assert.throws(
      () => PartyId.from(invalid),
      (error) => assertNamedError(error, PartyError, "InvalidPartyIdError"),
    );
  }
});
