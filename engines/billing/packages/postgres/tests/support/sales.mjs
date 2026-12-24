import { Currency, Decimal, Money } from "@pazos-dev/money";

export const UYU = Currency.create("UYU", 2);

export function money(text) {
  return Money.fromDecimal(text, UYU);
}

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function line(price = "10.00", overrides = {}) {
  const unitPrice = overrides.unitPrice ?? {
    kind: "reference",
    source: "list",
    referenceId: "list-1",
    referencePrice: money(price),
  };
  return {
    lineId: overrides.lineId ?? "l1",
    kind: overrides.kind ?? "service",
    sellableId: overrides.sellableId ?? "svc-1",
    quantity: overrides.quantity ?? dec("1"),
    unitPrice,
    ...(overrides.lineDiscount === undefined ? {} : { lineDiscount: overrides.lineDiscount }),
    ...(overrides.description === undefined ? {} : { description: overrides.description }),
    ...(overrides.taxes === undefined ? {} : { taxes: overrides.taxes }),
    ...(overrides.stockEffect === undefined ? {} : { stockEffect: overrides.stockEffect }),
    ...(overrides.warrantyPolicy === undefined ? {} : { warrantyPolicy: overrides.warrantyPolicy }),
  };
}

export function manualLine(applied, reference, overrides = {}) {
  return line(reference, {
    ...overrides,
    unitPrice: {
      kind: "manual",
      appliedPrice: money(applied),
      referencePrice: money(reference),
      priceOverride: {
        actorId: overrides.actorId ?? "actor-1",
        reason: overrides.reason ?? "negotiated",
      },
      ...(overrides.conversion === undefined ? {} : { conversion: overrides.conversion }),
    },
  });
}

export function quoteDto(overrides = {}) {
  return {
    id: overrides.id ?? "quote-1",
    direction: overrides.direction ?? "sale",
    counterparty: overrides.counterparty ?? {
      partyId: overrides.partyId ?? "party-1",
      name: "ACME",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    ...(overrides.validUntil === undefined ? {} : { validUntil: overrides.validUntil }),
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    lines: overrides.lines ?? [line(overrides.price ?? "10.00")],
  };
}

export function saleDto(overrides = {}) {
  return {
    id: overrides.id ?? "sale-1",
    counterparty: overrides.counterparty ?? {
      partyId: overrides.partyId ?? "party-1",
      name: "ACME",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    ...(overrides.roundingPolicy === undefined ? {} : { roundingPolicy: overrides.roundingPolicy }),
    ...(overrides.globalDiscount === undefined ? {} : { globalDiscount: overrides.globalDiscount }),
    lines: overrides.lines ?? [line(overrides.price ?? "10.00")],
  };
}
