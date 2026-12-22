import { UYU, amount, dec } from "./fixtures.mjs";

export const UNTIL = new Date("2026-02-01T00:00:00.000Z");
export const NOW = new Date("2026-01-15T00:00:00.000Z");

export function line(price, lineId = "l1", overrides = {}) {
  return {
    lineId,
    kind: "service",
    sellableId: "svc-1",
    quantity: dec("1"),
    unitPrice: {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(price),
    },
    ...overrides,
  };
}

export function quoteDto(overrides = {}) {
  return {
    id: overrides.id ?? "quote-1",
    direction: overrides.direction ?? "sale",
    counterparty: overrides.counterparty ?? { partyId: "party-1", name: "ACME" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    validUntil: overrides.validUntil === undefined ? UNTIL : overrides.validUntil,
    roundingPolicy: overrides.roundingPolicy,
    globalDiscount: overrides.globalDiscount,
    lines: overrides.lines ?? [line(overrides.price ?? "10.00")],
  };
}

export function saleDto(overrides = {}) {
  return {
    id: overrides.id ?? "sale-1",
    counterparty: overrides.counterparty ?? { partyId: "party-1", name: "ACME" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    roundingPolicy: overrides.roundingPolicy,
    globalDiscount: overrides.globalDiscount,
    lines: overrides.lines ?? [line(overrides.price ?? "10.00")],
  };
}
