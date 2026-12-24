import { PartySnapshot, PurchaseLine, RoundingPolicy } from "../../dist/index.js";
import { UYU, amount, dec } from "./fixtures.mjs";

export function purchaseLineInput(price, overrides = {}) {
  return {
    lineId: overrides.lineId ?? "l1",
    kind: overrides.kind ?? "product",
    sellableId: overrides.kind === "charge" ? undefined : (overrides.sellableId ?? "prod-1"),
    description: overrides.description,
    quantity: overrides.quantity ?? dec("1"),
    unitPrice: overrides.unitPrice ?? {
      kind: "reference",
      source: "list",
      referenceId: "list-1",
      referencePrice: amount(price ?? "10.00"),
    },
    ...(overrides.lineDiscount === undefined ? {} : { lineDiscount: overrides.lineDiscount }),
    ...(overrides.taxes === undefined ? {} : { taxes: overrides.taxes }),
    ...(overrides.stockEffect === undefined ? {} : { stockEffect: overrides.stockEffect }),
    ...(overrides.chargeKind === undefined ? {} : { chargeKind: overrides.chargeKind }),
  };
}

export function purchaseLine(price, overrides = {}) {
  return new PurchaseLine(purchaseLineInput(price, overrides));
}

export function party(overrides = {}) {
  return new PartySnapshot({
    partyId: overrides.partyId ?? "supplier-1",
    name: overrides.name ?? "Supplier SA",
    taxId: overrides.taxId,
    taxCondition: overrides.taxCondition,
    address: overrides.address,
  });
}

export function purchaseFields(overrides = {}) {
  return {
    id: overrides.id ?? "purchase-1",
    quoteId: overrides.quoteId ?? null,
    counterparty: overrides.counterparty ?? party(),
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    roundingPolicy: overrides.roundingPolicy ?? new RoundingPolicy(),
    globalDiscount: overrides.globalDiscount,
    costComponents: overrides.costComponents ?? [],
    lines: overrides.lines ?? [purchaseLine("10.00")],
  };
}

export function taxCredit(rate = "0.21", id = "vat-21") {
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

export function taxCost(rate = "0.02", id = "perception-2") {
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
