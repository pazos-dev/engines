import { PurchaseCommands } from "@pazos-dev/billing-core";

import { createFakeStock } from "../../../core/tests/support/stock-fake.mjs";
import { dec, money, purchaseDto, purchaseLine } from "./purchases.mjs";

export { createFakeStock };

export function receiptLine(price = "10.00", overrides = {}) {
  const base = purchaseLine(price, overrides);
  if (overrides.kind !== undefined && overrides.kind !== "product") {
    return base;
  }
  return {
    ...base,
    stockEffect: overrides.stockEffect ?? {
      articleId: overrides.articleId ?? "art-1",
      warehouseId: overrides.warehouseId ?? "wh-1",
      ...(overrides.lotIds === undefined ? {} : { lotIds: overrides.lotIds }),
    },
  };
}

export function receiptPurchaseDto(overrides = {}) {
  return purchaseDto({
    ...overrides,
    lines: overrides.lines ?? [receiptLine(overrides.price ?? "10.00")],
  });
}

export async function confirmedReceiptPurchase(db, scope, overrides = {}) {
  return db.unitOfWork.run(scope, async () => {
    const created = await PurchaseCommands.create(db.purchaseWriter, receiptPurchaseDto(overrides));
    return PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, null, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export function goodsReceiptContext(db, stock) {
  return {
    purchases: db.purchaseReader,
    goodsReceipts: db.goodsReceiptReader,
    goodsReceiptWriter: db.goodsReceiptWriter,
    stock,
    outbox: db.outbox,
  };
}

export function receiptInput(overrides = {}) {
  return {
    id: overrides.id ?? "gr-1",
    ...(overrides.occurredAt === undefined ? {} : { occurredAt: overrides.occurredAt }),
    lines: overrides.lines ?? [
      {
        purchaseLineId: overrides.purchaseLineId ?? "l1",
        quantity: overrides.quantity ?? dec("1"),
        warehouseId: overrides.warehouseId ?? "wh-1",
        ...(overrides.lots === undefined ? {} : { lots: overrides.lots }),
      },
    ],
  };
}

export async function runWithReceiptStock(db, stock, scope, work) {
  const saved = stock.snapshot();
  try {
    return await db.unitOfWork.run(scope, work);
  } catch (error) {
    stock.restore(saved);
    throw error;
  }
}

export function costComponent(kind, amountText, lineId) {
  return { kind, amount: money(amountText), ...(lineId === undefined ? {} : { lineId }) };
}
