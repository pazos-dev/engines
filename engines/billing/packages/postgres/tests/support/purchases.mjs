import { Currency, Decimal, Money } from "@pazos-dev/money";

export const UYU = Currency.create("UYU", 2);

export function money(text) {
  return Money.fromDecimal(text, UYU);
}

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function purchaseLine(price = "10.00", overrides = {}) {
  const unitPrice = overrides.unitPrice ?? {
    kind: "reference",
    source: "list",
    referenceId: "list-1",
    referencePrice: money(price),
  };
  return {
    lineId: overrides.lineId ?? "l1",
    kind: overrides.kind ?? "product",
    ...(overrides.kind === "charge"
      ? {}
      : { sellableId: overrides.sellableId ?? "prod-1", description: overrides.description }),
    ...(overrides.kind === "charge" ? { description: overrides.description ?? "Charge" } : {}),
    quantity: overrides.quantity ?? dec("1"),
    unitPrice,
    ...(overrides.lineDiscount === undefined ? {} : { lineDiscount: overrides.lineDiscount }),
    ...(overrides.taxes === undefined ? {} : { taxes: overrides.taxes }),
    ...(overrides.chargeKind === undefined ? {} : { chargeKind: overrides.chargeKind }),
  };
}

export function manualPurchaseLine(applied, reference, overrides = {}) {
  return purchaseLine(reference, {
    ...overrides,
    unitPrice: {
      kind: "manual",
      appliedPrice: money(applied),
      referencePrice: money(reference),
      priceOverride: {
        actorId: overrides.actorId ?? "buyer-1",
        reason: overrides.reason ?? "negotiated",
      },
      ...(overrides.conversion === undefined ? {} : { conversion: overrides.conversion }),
    },
  });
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

export function purchaseQuoteDto(overrides = {}) {
  return {
    id: overrides.id ?? "q-purchase-1",
    direction: "purchase",
    counterparty: overrides.counterparty ?? {
      partyId: overrides.partyId ?? "supplier-1",
      name: "Supplier SA",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    validUntil: overrides.validUntil ?? new Date("2026-02-01T00:00:00.000Z"),
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    lines: overrides.lines ?? [purchaseLine(overrides.price ?? "10.00")],
  };
}
