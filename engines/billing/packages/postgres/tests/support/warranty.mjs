import { PurchaseCommands, SaleCommands } from "@pazos-dev/billing-core";

import { createFakeStock } from "../../../core/tests/support/stock-fake.mjs";
import { dec, line, saleDto } from "./sales.mjs";
import { receiptLine, receiptPurchaseDto } from "./goods-receipts.mjs";
import { fulfillmentContext } from "./fulfillment.mjs";

export const POLICY_QTY = { policyId: "pol-qty", tracking: "quantity", term: { days: 30 } };
export const POLICY_UNIT = { policyId: "pol-unit", tracking: "unit", start: "delivery" };

export function withPolicy(input, warrantyPolicy) {
  return { ...input, warrantyPolicy };
}

export function warrantyLine(price, overrides = {}) {
  return line(price, overrides);
}

export function warrantyReceiptLine(price, overrides = {}) {
  return withPolicy(
    receiptLine(price, {
      lineId: overrides.lineId,
      quantity: overrides.quantity,
      ...(overrides.stockEffect === undefined ? {} : { stockEffect: overrides.stockEffect }),
    }),
    overrides.warrantyPolicy,
  );
}

export async function confirmedServiceSale(db, scope, overrides = {}) {
  const input = saleDto({
    id: overrides.id ?? "sale-svc",
    partyId: overrides.partyId ?? "party-1",
    lines: overrides.lines ?? [
      warrantyLine(overrides.price ?? "10.00", {
        lineId: overrides.lineId ?? "s1",
        kind: overrides.kind ?? "service",
        sellableId: overrides.sellableId ?? "svc-1",
        quantity: overrides.quantity ?? dec("1"),
        warrantyPolicy: overrides.warrantyPolicy ?? null,
      }),
    ],
  });
  return db.unitOfWork.run(scope, async () => {
    const created = await SaleCommands.create(db.saleWriter, input);
    return SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, {
      saleId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export async function confirmedWarrantyPurchase(db, scope, overrides = {}) {
  const input = receiptPurchaseDto({
    id: overrides.id ?? "purchase-1",
    partyId: overrides.partyId ?? "supplier-1",
    lines: overrides.lines ?? [
      warrantyReceiptLine(overrides.price ?? "10.00", {
        lineId: overrides.lineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warrantyPolicy: overrides.warrantyPolicy ?? null,
      }),
    ],
  });
  return db.unitOfWork.run(scope, async () => {
    const created = await PurchaseCommands.create(db.purchaseWriter, input);
    return PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, null, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export function stockContext(db, stock) {
  return fulfillmentContext(db, stock ?? createFakeStock());
}

export function serviceDeliveryInput(overrides = {}) {
  const saleLineId = overrides.saleLineId ?? "s1";
  const quantity = overrides.quantity ?? dec("1");
  return {
    id: overrides.id ?? "del-svc-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        saleLineId,
        quantity,
        ...(overrides.unitIds === undefined ? {} : { unitIds: overrides.unitIds }),
      },
    ],
  };
}
