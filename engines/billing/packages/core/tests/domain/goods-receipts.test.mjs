import test from "node:test";
import assert from "node:assert/strict";

import { Decimal } from "@pazos-dev/money";

import { FulfillmentError, GoodsReceipt, GoodsReceiptLine } from "../../dist/index.js";
import { assertDomainError } from "../support/fixtures.mjs";

function dec(text) {
  return Decimal.fromDecimal(text);
}

test("goods receipts domain: constructs an immutable receipt with lines, lots and occurredAt", () => {
  const occurredAt = new Date("2026-01-15T00:00:00.000Z");
  const receipt = new GoodsReceipt({
    id: " gr-1 ",
    purchaseId: " purchase-1 ",
    occurredAt,
    lines: [
      new GoodsReceiptLine({
        purchaseLineId: " l1 ",
        quantity: dec("2"),
        warehouseId: " wh-1 ",
        lots: [
          { lotId: "lot-a", quantity: dec("1") },
          { lotId: "lot-b", quantity: dec("1") },
        ],
      }),
      new GoodsReceiptLine({
        purchaseLineId: "l2",
        quantity: dec("1"),
        warehouseId: "wh-1",
      }),
    ],
  });
  assert.equal(receipt.id, "gr-1");
  assert.equal(receipt.purchaseId, "purchase-1");
  assert.equal(receipt.invoiceId, null);
  assert.equal(receipt.occurredAt.getTime(), occurredAt.getTime());
  assert.notEqual(receipt.occurredAt, occurredAt);
  assert.equal(receipt.lines[0].purchaseLineId, "l1");
  assert.equal(receipt.lines[0].lots.length, 2);
  assert.equal(receipt.lines[1].lots, null);
  assert.equal(Object.isFrozen(receipt), true);
  assert.equal(Object.isFrozen(receipt.lines), true);
  assert.equal(Object.isFrozen(receipt.lines[0]), true);
  assert.equal(Object.isFrozen(receipt.lines[0].lots[0]), true);
  assert.throws(() => {
    receipt.id = "other";
  }, TypeError);
});

test("goods receipts domain: rejects invalid identity, lines, quantities and lots", () => {
  assert.throws(
    () => new GoodsReceipt({ id: " ", purchaseId: "p1", lines: [] }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptIdError", FulfillmentError),
  );
  assert.throws(
    () => new GoodsReceipt({ id: "gr", purchaseId: " ", lines: [] }),
    (error) => assertDomainError(error, "InvalidFulfillmentPurchaseIdError", FulfillmentError),
  );
  assert.throws(
    () => new GoodsReceipt({ id: "gr", purchaseId: "p1", lines: [] }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptLineError", FulfillmentError),
  );
  const line = () =>
    new GoodsReceiptLine({ purchaseLineId: "l1", quantity: dec("1"), warehouseId: "wh-1" });
  assert.throws(
    () =>
      new GoodsReceipt({
        id: "gr",
        purchaseId: "p1",
        lines: [line(), line()],
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptLineError", FulfillmentError),
  );
  assert.throws(
    () => new GoodsReceipt({ id: "gr", purchaseId: "p1", lines: ["bad"] }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptLineError", FulfillmentError),
  );
  assert.throws(
    () => new GoodsReceipt({ id: "gr", purchaseId: "p1", invoiceId: " ", lines: [line()] }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptInvoiceIdError", FulfillmentError),
  );
  assert.throws(
    () =>
      new GoodsReceipt({
        id: "gr",
        purchaseId: "p1",
        occurredAt: new Date("bad"),
        lines: [line()],
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptOccurredAtError", FulfillmentError),
  );
  assert.throws(
    () =>
      new GoodsReceiptLine({
        purchaseLineId: "l1",
        quantity: dec("0"),
        warehouseId: "wh-1",
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptQuantityError", FulfillmentError),
  );
  assert.throws(
    () =>
      new GoodsReceiptLine({
        purchaseLineId: "l1",
        quantity: dec("1.5"),
        warehouseId: "wh-1",
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptQuantityError", FulfillmentError),
  );
  assert.throws(
    () =>
      new GoodsReceiptLine({
        purchaseLineId: "l1",
        quantity: dec("2"),
        warehouseId: "wh-1",
        lots: [
          { lotId: "lot-a", quantity: dec("1") },
          { lotId: "lot-a", quantity: dec("1") },
        ],
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptLotsError", FulfillmentError),
  );
  assert.throws(
    () =>
      new GoodsReceiptLine({
        purchaseLineId: "l1",
        quantity: dec("1"),
        warehouseId: "wh-1",
        lots: [{ lotId: "lot-a", quantity: dec("2") }],
      }),
    (error) => assertDomainError(error, "InvalidGoodsReceiptLotsError", FulfillmentError),
  );
});
