import { PurchaseCommands } from "../../dist/index.js";
import { UYU, amount, dec } from "./fixtures.mjs";

export { dec };

export function receiptPurchaseLine(price = "10.00", overrides = {}) {
  const stockEffect = overrides.stockEffect ?? {
    articleId: overrides.articleId ?? "art-1",
    warehouseId: overrides.warehouseId ?? "wh-1",
    ...(overrides.lotIds === undefined ? {} : { lotIds: overrides.lotIds }),
  };
  return {
    lineId: overrides.lineId ?? "l1",
    kind: overrides.kind ?? "product",
    sellableId: overrides.kind === "charge" ? undefined : (overrides.sellableId ?? "prod-1"),
    ...(overrides.kind === "charge" ? { description: overrides.description ?? "Charge" } : {}),
    ...(overrides.kind === undefined || overrides.kind === "product" ? { stockEffect } : {}),
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(price),
    },
    ...(overrides.taxes === undefined ? {} : { taxes: overrides.taxes }),
    ...(overrides.lineDiscount === undefined ? {} : { lineDiscount: overrides.lineDiscount }),
  };
}

export function receiptPurchaseDto(overrides = {}) {
  return {
    id: overrides.id ?? "purchase-1",
    counterparty: overrides.counterparty ?? {
      partyId: overrides.partyId ?? "supplier-1",
      name: overrides.name ?? "Supplier SA",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    ...(overrides.costComponents === undefined ? {} : { costComponents: overrides.costComponents }),
    lines: overrides.lines ?? [receiptPurchaseLine(overrides.price ?? "10.00")],
  };
}

export function goodsReceiptInput(overrides = {}) {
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

export async function confirmedReceiptPurchase(env, options = {}) {
  const created = await PurchaseCommands.create(
    env.purchases.purchaseWriter,
    receiptPurchaseDto(options),
  );
  return env.transaction(() =>
    PurchaseCommands.confirm(env.purchases.purchaseReader, env.purchases.purchaseWriter, null, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    }),
  );
}

export function costTax(rate = "0.02", id = "perception-2") {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: id,
      code: id.toUpperCase(),
      name: `Tax ${id}`,
      rate: dec(rate),
      purchaseTreatment: "cost",
    },
  };
}

export function creditTax(rate = "0.21", id = "vat-21") {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: id,
      code: id.toUpperCase(),
      name: `Tax ${id}`,
      rate: dec(rate),
      purchaseTreatment: "credit",
    },
  };
}
