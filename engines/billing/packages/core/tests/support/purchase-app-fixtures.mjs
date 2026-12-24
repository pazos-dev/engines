import { UYU, amount, dec } from "./fixtures.mjs";

export const UNTIL = new Date("2026-02-01T00:00:00.000Z");
export const NOW = new Date("2026-01-15T00:00:00.000Z");

export function purchaseLine(price = "10.00", overrides = {}) {
  return {
    lineId: overrides.lineId ?? "l1",
    kind: overrides.kind ?? "product",
    sellableId: overrides.sellableId ?? "prod-1",
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(price),
    },
    ...(overrides.lineDiscount === undefined ? {} : { lineDiscount: overrides.lineDiscount }),
    ...(overrides.taxes === undefined ? {} : { taxes: overrides.taxes }),
    ...(overrides.chargeKind === undefined ? {} : { chargeKind: overrides.chargeKind }),
  };
}

export function purchaseDto(overrides = {}) {
  return {
    id: overrides.id ?? "purchase-1",
    counterparty: overrides.counterparty ?? {
      partyId: overrides.partyId ?? "supplier-1",
      name: "Supplier SA",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    ...(overrides.costComponents === undefined ? {} : { costComponents: overrides.costComponents }),
    lines: overrides.lines ?? [purchaseLine(overrides.price ?? "10.00")],
  };
}

export function quoteDto(overrides = {}) {
  return {
    id: overrides.id ?? "q-purchase-1",
    direction: overrides.direction ?? "purchase",
    counterparty: overrides.counterparty ?? { partyId: "supplier-1", name: "Supplier SA" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    validUntil: overrides.validUntil === undefined ? UNTIL : overrides.validUntil,
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    lines: overrides.lines ?? [purchaseLine(overrides.price ?? "10.00")],
  };
}
