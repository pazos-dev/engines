import { PartySnapshot, QuoteLine, RoundingPolicy, SaleLine } from "../../dist/index.js";
import { UYU, amount, assertDomainError, dec } from "./fixtures.mjs";

export const NOW = new Date("2026-01-15T00:00:00.000Z");
export const VALID_UNTIL = new Date("2026-02-01T00:00:00.000Z");

export function party(overrides = {}) {
  return new PartySnapshot({
    partyId: overrides.partyId ?? "party-1",
    name: overrides.name ?? "  ACME  ",
    taxId: overrides.taxId,
    taxCondition: overrides.taxCondition,
    address: overrides.address,
  });
}

export function lineInput(price) {
  return {
    lineId: "l1",
    kind: "service",
    sellableId: "svc-1",
    quantity: dec("1"),
    unitPrice: {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(price),
    },
  };
}

export function quoteFields(overrides = {}) {
  return {
    id: overrides.id ?? "quote-1",
    direction: overrides.direction ?? "sale",
    counterparty: overrides.counterparty ?? party(),
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    validUntil: overrides.validUntil === undefined ? VALID_UNTIL : overrides.validUntil,
    roundingPolicy: overrides.roundingPolicy ?? new RoundingPolicy(),
    globalDiscount: overrides.globalDiscount,
    lines: overrides.lines ?? [new QuoteLine(lineInput("10.00"))],
  };
}

export function saleFields(overrides = {}) {
  return {
    id: overrides.id ?? "sale-1",
    quoteId: overrides.quoteId ?? null,
    counterparty: overrides.counterparty ?? party(),
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    roundingPolicy: overrides.roundingPolicy ?? new RoundingPolicy(),
    globalDiscount: overrides.globalDiscount,
    lines: overrides.lines ?? [new SaleLine(lineInput("10.00"))],
  };
}

export { UYU, amount, assertDomainError, dec };
