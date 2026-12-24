import test from "node:test";
import assert from "node:assert/strict";

import { Purchase, PurchaseCostComponent, PurchaseError, PurchaseLine } from "../../dist/index.js";
import { USD, amount, assertDomainError, dec } from "../support/fixtures.mjs";
import {
  purchaseFields,
  purchaseLine,
  purchaseLineInput,
  taxCost,
  taxCredit,
} from "../support/purchase-fixtures.mjs";

test("Purchase costing: distinguishes credit and cost taxes and conserves minor units", () => {
  const purchase = new Purchase(
    purchaseFields({
      lines: [
        purchaseLine("2.00", {
          lineId: "l1",
          quantity: dec("3"),
          taxes: [taxCredit("0.21", "vat-21")],
        }),
        purchaseLine("3.00", {
          lineId: "l2",
          quantity: dec("1"),
          taxes: [taxCost("0.02", "perception-2")],
        }),
      ],
      costComponents: [
        { kind: "freight", amount: amount("1.00") },
        { kind: "insurance", amount: amount("0.02"), lineId: "l2" },
        { kind: "perception", amount: amount("0.05") },
      ],
    }),
  );

  assert.equal(purchase.calculation.totals.net.toDecimal(), "9.00");
  assert.equal(purchase.calculation.totals.taxes.toDecimal(), "1.32");
  assert.equal(purchase.calculation.totals.total.toDecimal(), "10.32");

  const breakdown = purchase.costBreakdown;
  assert.equal(breakdown.lines.length, 2);
  const [first, second] = breakdown.lines;
  assert.equal(first.lineId, "l1");
  assert.equal(first.net.toDecimal(), "6.00");
  assert.equal(first.recoverableTaxes.toDecimal(), "1.26");
  assert.equal(first.nonRecoverableTaxes.toDecimal(), "0.00");
  assert.equal(first.costComponents.toDecimal(), "0.70");
  assert.equal(first.cost.toDecimal(), "6.70");
  assert.equal(second.lineId, "l2");
  assert.equal(second.net.toDecimal(), "3.00");
  assert.equal(second.recoverableTaxes.toDecimal(), "0.00");
  assert.equal(second.nonRecoverableTaxes.toDecimal(), "0.06");
  assert.equal(second.costComponents.toDecimal(), "0.37");
  assert.equal(second.cost.toDecimal(), "3.43");

  assert.equal(breakdown.totals.net.toDecimal(), "9.00");
  assert.equal(breakdown.totals.recoverableTaxes.toDecimal(), "1.26");
  assert.equal(breakdown.totals.nonRecoverableTaxes.toDecimal(), "0.06");
  assert.equal(breakdown.totals.costComponents.toDecimal(), "1.07");
  assert.equal(breakdown.totals.cost.toDecimal(), "10.13");
  assert.equal(
    breakdown.lines.reduce((sum, line) => sum + line.costComponents.minorUnits, 0n),
    breakdown.totals.costComponents.minorUnits,
  );
  assert.equal(
    breakdown.lines.reduce((sum, line) => sum + line.cost.minorUnits, 0n),
    breakdown.totals.cost.minorUnits,
  );
  assert.equal(
    breakdown.totals.cost.minorUnits,
    breakdown.totals.net.minorUnits +
      breakdown.totals.nonRecoverableTaxes.minorUnits +
      breakdown.totals.costComponents.minorUnits,
  );
  assert.equal(Object.isFrozen(breakdown), true);
  assert.equal(Object.isFrozen(breakdown.lines[0]), true);
});

test("Purchase costing: inclusive credit tax stays out of cost", () => {
  const purchase = new Purchase(
    purchaseFields({
      pricesIncludeTaxes: true,
      lines: [purchaseLine("12.10", { taxes: [taxCredit("0.21", "vat-21")] })],
    }),
  );
  const line = purchase.costBreakdown.lines[0];
  assert.equal(line.net.toDecimal(), "10.00");
  assert.equal(line.recoverableTaxes.toDecimal(), "2.10");
  assert.equal(line.nonRecoverableTaxes.toDecimal(), "0.00");
  assert.equal(line.cost.toDecimal(), "10.00");
  assert.equal(purchase.costBreakdown.totals.cost.toDecimal(), "10.00");
  assert.equal(purchase.calculation.totals.total.toDecimal(), "12.10");
});

test("Purchase costing: rejects double counting charges already in a line and invalid components", () => {
  const chargeLine = purchaseLine("5.00", {
    lineId: "charge-1",
    kind: "charge",
    description: "Supplier freight",
    chargeKind: "freight",
  });
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          lines: [purchaseLine("10.00"), chargeLine],
          costComponents: [{ kind: "freight", amount: amount("2.00") }],
        }),
      ),
    (error) => assertDomainError(error, "DuplicateCostChargeError", PurchaseError),
  );
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          lines: [chargeLine, purchaseLine("10.00", { lineId: "l2" })],
          costComponents: [{ kind: "insurance", amount: amount("2.00"), lineId: "charge-1" }],
        }),
      ),
    (error) => assertDomainError(error, "DuplicateCostChargeError", PurchaseError),
  );
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          costComponents: [{ kind: "other", amount: amount("1.00") }],
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseCostComponentError", PurchaseError),
  );
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          costComponents: [{ kind: "freight", amount: amount("1.00", USD) }],
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseCostComponentError", PurchaseError),
  );
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          costComponents: [{ kind: "freight", amount: amount("-1.00") }],
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseCostComponentError", PurchaseError),
  );
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          costComponents: [{ kind: "freight", amount: amount("1.00"), lineId: "missing" }],
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseCostComponentError", PurchaseError),
  );
  const component = new PurchaseCostComponent({ kind: "freight", amount: amount("1.00") });
  assert.equal(component.kind, "freight");
  assert.equal(component.lineId, null);
  assert.equal(Object.isFrozen(component), true);
});

test("Purchase costing: rejects components without eligible lines and invalid chargeKind", () => {
  const chargeOnly = purchaseLine("5.00", {
    lineId: "charge-1",
    kind: "charge",
    description: "Supplier freight",
    chargeKind: "freight",
  });
  assert.throws(
    () =>
      new Purchase(
        purchaseFields({
          lines: [chargeOnly],
          costComponents: [{ kind: "insurance", amount: amount("1.00") }],
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseCostComponentError", PurchaseError),
  );
  assert.throws(
    () =>
      new PurchaseLine(
        purchaseLineInput("1.00", {
          lineId: "svc-charge",
          kind: "service",
          sellableId: "svc-1",
          chargeKind: "freight",
        }),
      ),
    (error) => assertDomainError(error, "InvalidPurchaseLineError", PurchaseError),
  );
});
