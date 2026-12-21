import test from "node:test";
import assert from "node:assert/strict";

import { Decimal } from "@pazos-dev/money";

import {
  CommercialCalculationError,
  DomainError,
  RoundingPolicy,
  RoundingPolicySetting,
  RoundingPolicySettingError,
  TaxDefinition,
  TaxDefinitionError,
  ValidityWindow,
  ValidityWindowError,
} from "../../dist/index.js";

const from = new Date("2026-01-01T00:00:00.000Z");
const until = new Date("2026-07-01T00:00:00.000Z");

function taxDefinition(overrides = {}) {
  return new TaxDefinition({
    id: overrides.id ?? "tax-1",
    code: overrides.code ?? " IVA21 ",
    name: overrides.name ?? " IVA 21% ",
    rate: overrides.rate ?? Decimal.fromDecimal("0.21"),
    purchaseTreatment: overrides.purchaseTreatment ?? "credit",
    validFrom: overrides.validFrom ?? from,
    validUntil: overrides.validUntil === undefined ? until : overrides.validUntil,
    version: overrides.version ?? 1,
  });
}

test("ValidityWindow: normalizes instants, checks order and uses [from, until)", () => {
  const window = new ValidityWindow({ validFrom: from, validUntil: until });

  assert.equal(window.validFrom.toISOString(), from.toISOString());
  assert.equal(window.validUntil.toISOString(), until.toISOString());
  assert.equal(window.contains(new Date(from.getTime())), true);
  assert.equal(window.contains(new Date(until.getTime() - 1)), true);
  assert.equal(window.contains(until), false);
  assert.equal(window.contains(new Date(from.getTime() - 1)), false);
  assert.equal(Object.isFrozen(window), true);

  const open = new ValidityWindow({ validFrom: from });
  assert.equal(open.validUntil, null);
  assert.equal(open.contains(until), true);

  for (const props of [
    { validFrom: new Date(until.getTime()), validUntil: new Date(from.getTime()) },
    { validFrom: new Date(until.getTime()), validUntil: new Date(until.getTime()) },
    { validFrom: new Date("invalid") },
    { validFrom: from, validUntil: "2026-02-01" },
  ]) {
    assert.throws(
      () => new ValidityWindow(props),
      (error) => {
        assert.ok(error instanceof ValidityWindowError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidValidityWindowError");
        return true;
      },
    );
  }
  assert.equal(window.equals(new ValidityWindow({ validFrom: from, validUntil: until })), true);
  assert.equal(window.equals(open), false);
});

test("TaxDefinition: trims fields, freezes, and validates code, rate, treatment and validity", () => {
  const definition = taxDefinition();

  assert.equal(definition.id, "tax-1");
  assert.equal(definition.code, "IVA21");
  assert.equal(definition.name, "IVA 21%");
  assert.equal(definition.rate.toDecimal(), "0.21");
  assert.equal(definition.purchaseTreatment, "credit");
  assert.equal(definition.validFrom.toISOString(), from.toISOString());
  assert.equal(definition.validUntil.toISOString(), until.toISOString());
  assert.equal(definition.version, 1);
  assert.equal(Object.isFrozen(definition), true);
  assert.equal(taxDefinition({ validUntil: null }).validUntil, null);

  const invalidCases = [
    [{ id: "" }, "InvalidTaxDefinitionIdError"],
    [{ code: "  " }, "InvalidTaxDefinitionCodeError"],
    [{ name: "" }, "InvalidTaxDefinitionNameError"],
    [{ rate: Decimal.fromDecimal("-0.01") }, "InvalidTaxDefinitionRateError"],
    [{ rate: 0.21 }, "InvalidTaxDefinitionRateError"],
    [{ purchaseTreatment: "recoverable" }, "InvalidTaxDefinitionTreatmentError"],
    [{ version: 0 }, "InvalidTaxDefinitionVersionError"],
    [{ version: 1.5 }, "InvalidTaxDefinitionVersionError"],
    [{ validFrom: until, validUntil: from }, "InvalidValidityWindowError"],
  ];
  for (const [overrides, name] of invalidCases) {
    assert.throws(
      () => taxDefinition(overrides),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, name);
        if (name !== "InvalidValidityWindowError") {
          assert.ok(error instanceof TaxDefinitionError);
        }
        return true;
      },
      JSON.stringify(overrides),
    );
  }
});

test("RoundingPolicy: defaults to HALF_UP and per-line, validates allowed values and freezes", () => {
  const defaults = new RoundingPolicy();
  assert.equal(defaults.mode, "HALF_UP");
  assert.equal(defaults.taxTiming, "per-line");
  assert.equal(Object.isFrozen(defaults), true);
  assert.equal(RoundingPolicy.default().equals(defaults), true);

  const custom = new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" });
  assert.equal(custom.mode, "HALF_EVEN");
  assert.equal(custom.taxTiming, "per-tax");
  assert.equal(custom.equals(defaults), false);
  assert.equal(
    defaults.equals(new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-line" })),
    true,
  );

  for (const props of [
    { mode: "CEIL" },
    { mode: null },
    { taxTiming: "per-document" },
    { taxTiming: 1 },
  ]) {
    assert.throws(
      () => new RoundingPolicy(props),
      (error) => {
        assert.ok(error instanceof CommercialCalculationError);
        assert.equal(error.name, "InvalidRoundingPolicyError");
        return true;
      },
      JSON.stringify(props),
    );
  }
});

test("RoundingPolicySetting: validates and freezes per-document configuration", () => {
  const policy = new RoundingPolicy({ mode: "DOWN", taxTiming: "per-tax" });
  const setting = new RoundingPolicySetting(" invoice ", policy);

  assert.equal(setting.documentType, "invoice");
  assert.equal(setting.policy, policy);
  assert.equal(Object.isFrozen(setting), true);

  for (const documentType of ["", "   ", null, 7]) {
    assert.throws(
      () => new RoundingPolicySetting(documentType, policy),
      (error) => {
        assert.ok(error instanceof RoundingPolicySettingError);
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "InvalidDocumentTypeError");
        return true;
      },
    );
  }
});
