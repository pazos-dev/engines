import test from "node:test";
import assert from "node:assert/strict";

import { Decimal } from "@pazos-dev/money";

import {
  Delivery,
  DeliveryLine,
  DomainError,
  FulfillmentError,
  StockError,
} from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";

const dec = (text) => Decimal.fromDecimal(text);

test("fulfillment domain: delivery lines validate positive integers, warehouse and explicit lots", () => {
  const line = new DeliveryLine({
    saleLineId: "l1",
    quantity: dec("3"),
    warehouseId: "wh-1",
    lots: [
      { lotId: "lot-a", quantity: dec("1") },
      { lotId: "lot-b", quantity: dec("2") },
    ],
  });
  assert.equal(line.quantity.toDecimal(), "3");
  assert.equal(line.lots.length, 2);
  assert.ok(Object.isFrozen(line));
  assert.ok(Object.isFrozen(line.lots));

  const invalid = [
    () => new DeliveryLine({ saleLineId: " ", quantity: dec("1"), warehouseId: "wh-1" }),
    () => new DeliveryLine({ saleLineId: "l1", quantity: dec("0"), warehouseId: "wh-1" }),
    () => new DeliveryLine({ saleLineId: "l1", quantity: dec("1.5"), warehouseId: "wh-1" }),
    () => new DeliveryLine({ saleLineId: "l1", quantity: dec("-1"), warehouseId: "wh-1" }),
    () => new DeliveryLine({ saleLineId: "l1", quantity: dec("1"), warehouseId: "" }),
    () =>
      new DeliveryLine({
        saleLineId: "l1",
        quantity: dec("2"),
        warehouseId: "wh-1",
        lots: [{ lotId: "lot-a", quantity: dec("1") }],
      }),
    () =>
      new DeliveryLine({
        saleLineId: "l1",
        quantity: dec("1"),
        warehouseId: "wh-1",
        lots: [{ lotId: "lot-a", quantity: dec("0") }],
      }),
    () =>
      new DeliveryLine({
        saleLineId: "l1",
        quantity: dec("2"),
        warehouseId: "wh-1",
        lots: [
          { lotId: "lot-a", quantity: dec("1") },
          { lotId: "lot-a", quantity: dec("1") },
        ],
      }),
  ];
  for (const build of invalid) {
    assert.throws(build, (error) => {
      assert.ok(error instanceof FulfillmentError);
      assert.ok(error instanceof DomainError);
      return true;
    });
  }
});

test("fulfillment domain: delivery validates identity, unique sale lines, date and sequence total", () => {
  const line = (saleLineId, quantity = "1") =>
    new DeliveryLine({ saleLineId, quantity: dec(quantity), warehouseId: "wh-1" });
  const delivery = new Delivery({
    id: "del-1",
    saleId: "sale-1",
    occurredAt: new Date("2026-01-15T00:00:00.000Z"),
    lines: [line("l1", "2"), line("l2", "1")],
  });
  assert.equal(delivery.lines.length, 2);
  assert.equal(delivery.occurredAt.toISOString(), "2026-01-15T00:00:00.000Z");
  assert.ok(Object.isFrozen(delivery));

  assert.throws(
    () => new Delivery({ id: "", saleId: "sale-1", lines: [line("l1")] }),
    (error) => assertDomainError(error, "InvalidDeliveryIdError", FulfillmentError),
  );
  assert.throws(
    () => new Delivery({ id: "d", saleId: " ", lines: [line("l1")] }),
    (error) => assertDomainError(error, "InvalidFulfillmentSaleIdError", FulfillmentError),
  );
  assert.throws(
    () => new Delivery({ id: "d", saleId: "sale-1", lines: [] }),
    (error) => assertDomainError(error, "InvalidDeliveryLineError", FulfillmentError),
  );
  assert.throws(
    () => new Delivery({ id: "d", saleId: "sale-1", lines: [line("l1"), line("l1")] }),
    (error) => assertDomainError(error, "InvalidDeliveryLineError", FulfillmentError),
  );
  assert.throws(
    () =>
      new Delivery({
        id: "d",
        saleId: "sale-1",
        occurredAt: new Date("not-a-date"),
        lines: [line("l1")],
      }),
    (error) => assertDomainError(error, "InvalidDeliveryOccurredAtError", FulfillmentError),
  );
});

test("fulfillment errors: stock port maps Inventory failure categories to stable names", () => {
  const cases = [
    [
      StockError.insufficientAvailableStock("a", "w", dec("1"), dec("2")),
      "InsufficientAvailableStockError",
    ],
    [StockError.insufficientStock("a", "w", dec("1"), dec("2"), "lot-1"), "InsufficientStockError"],
    [StockError.invalidTransition("cannot move"), "InvalidReservationTransitionError"],
    [StockError.ambiguousSelection("sale-1", "a", "w", 2), "ReservationSelectionAmbiguousError"],
    [StockError.consumptionConflict("lost race"), "ReservationConsumptionConflictError"],
    [StockError.targetNotOpen("missing"), "ReservationTargetNotOpenError"],
    [StockError.invalidRequest("bad"), "InvalidStockRequestError"],
  ];
  for (const [error, name] of cases) {
    assert.ok(error instanceof StockError);
    assert.ok(error instanceof DomainError);
    assert.equal(error.name, name);
  }
});
