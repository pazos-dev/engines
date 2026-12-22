import { FulfillmentCommands, SaleCommands } from "@pazos-dev/billing-core";

import { createFakeStock } from "../../../core/tests/support/stock-fake.mjs";
import { dec, line, saleDto } from "./sales.mjs";

export { createFakeStock };

export function fulfillmentContext(db, stock) {
  return {
    sales: db.saleReader,
    saleWriter: db.saleWriter,
    roundingPolicies: db.roundingPolicies,
    deliveries: db.deliveryReader,
    deliveryWriter: db.deliveryWriter,
    stock,
    outbox: db.outbox,
    idempotency: db.idempotency,
  };
}

export function stockSaleDto(overrides = {}) {
  return saleDto({
    id: overrides.id ?? "sale-1",
    partyId: overrides.partyId ?? "party-1",
    currency: overrides.currency,
    lines: overrides.lines ?? [
      line(overrides.price ?? "10.00", {
        lineId: overrides.lineId ?? "l1",
        kind: "product",
        sellableId: "prod-1",
        quantity: overrides.quantity ?? dec("2"),
        stockEffect: {
          articleId: overrides.articleId ?? "art-1",
          warehouseId: overrides.warehouseId ?? "wh-1",
          ...(overrides.lotIds === undefined ? {} : { lotIds: overrides.lotIds }),
        },
      }),
    ],
  });
}

export async function draftStockSale(db, scope, overrides = {}) {
  return db.unitOfWork.run(scope, () =>
    SaleCommands.create(db.saleWriter, stockSaleDto(overrides)),
  );
}

export async function runWithStock(db, stock, scope, work) {
  const saved = stock.snapshot();
  try {
    return await db.unitOfWork.run(scope, work);
  } catch (error) {
    stock.restore(saved);
    throw error;
  }
}

export async function confirmedStockSale(db, scope, stock, overrides = {}) {
  return runWithStock(db, stock, scope, async () => {
    const created = await SaleCommands.create(db.saleWriter, stockSaleDto(overrides));
    return FulfillmentCommands.confirmSale(fulfillmentContext(db, stock), {
      saleId: created.id,
      expectedRevision: created.revision,
      ...(overrides.stockPolicy === undefined ? {} : { stockPolicy: overrides.stockPolicy }),
      ...(overrides.expiresAt === undefined ? {} : { expiresAt: overrides.expiresAt }),
    });
  });
}

export function deliveryInput(overrides = {}) {
  return {
    id: overrides.id ?? "del-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        saleLineId: overrides.saleLineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warehouseId: overrides.warehouseId ?? "wh-1",
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      },
    ],
  };
}
