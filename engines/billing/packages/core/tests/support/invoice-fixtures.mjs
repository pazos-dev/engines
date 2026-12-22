import {
  CommercialCalculation,
  CommercialCalculationError,
  Invoice,
  InvoiceLine,
  InvoiceLineSnapshot,
  InvoiceLineSource,
  PartySnapshot,
  RoundingPolicy,
  SourceLineUsage,
  SourceUsageAllocator,
} from "../../dist/index.js";
import { UYU, amount, dec, serviceLine } from "./fixtures.mjs";

export function taxApplication(taxDefinitionId = "vat-21", rate = "0.21", overrides = {}) {
  return {
    status: overrides.status ?? "taxed",
    definition: {
      taxDefinitionId,
      code: overrides.code ?? "IVA21",
      name: overrides.name ?? "IVA 21%",
      rate: dec(rate),
      purchaseTreatment: overrides.purchaseTreatment ?? "credit",
    },
  };
}

export function sourceLineSnapshot(overrides = {}) {
  const price = overrides.price ?? "10.00";
  const quantity = overrides.quantity ?? dec("3");
  const taxes = overrides.taxes ?? [taxApplication()];
  const lineDiscount = overrides.lineDiscount ?? { kind: "rate", rate: dec("0.10") };
  const globalDiscount = overrides.globalDiscount ?? { kind: "amount", amount: amount("1.20") };
  const kind = overrides.kind ?? "service";
  const line = serviceLine(amount(price), { lineId: "l1", sellableId: "svc-1", quantity });
  const calculation = CommercialCalculation.calculate({
    currency: UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    roundingPolicy: overrides.roundingPolicy ?? RoundingPolicy.default(),
    globalDiscount,
    lines: [
      {
        ...line,
        kind,
        ...(kind === "service" ? {} : { description: "Manual line" }),
        ...(kind === "service" ? {} : { sellableId: undefined }),
        lineDiscount,
        taxes,
      },
    ],
  });
  const calcLine = calculation.lines[0];
  return {
    sourceType: overrides.sourceType ?? "sale",
    sourceId: overrides.sourceId ?? "sale-1",
    sourceLineId: overrides.sourceLineId ?? "l1",
    currency: overrides.currency ?? UYU,
    kind: calcLine.kind,
    sellableId: calcLine.kind === "service" || calcLine.kind === "product" ? "svc-1" : null,
    description: overrides.description ?? null,
    price: calcLine.price,
    lineDiscount,
    taxes,
    stockEffect: overrides.stockEffect ?? null,
    calculation: calcLine,
  };
}

export function zeroUsage(source) {
  return SourceLineUsage.zero(
    {
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceLineId: source.sourceLineId,
    },
    source.currency,
  );
}

export function lineSnapshotOf(source) {
  return new InvoiceLineSnapshot({
    kind: source.kind,
    sellableId: source.sellableId,
    description: source.description,
    price: source.price,
    lineDiscount: source.lineDiscount,
    taxes: source.taxes,
    stockEffect: source.stockEffect,
  });
}

export function allocatedLine(lineId, entries) {
  const sources = entries.map(({ source, consumed, quantity }) => {
    const allocation = SourceUsageAllocator.allocate(
      source,
      consumed ?? zeroUsage(source),
      quantity ?? source.calculation.quantity,
    );
    return new InvoiceLineSource(allocation);
  });
  const first = entries[0].source;
  return new InvoiceLine({
    lineId,
    snapshot: lineSnapshotOf(first),
    sources,
  });
}

export function invoiceOf(overrides = {}) {
  const lines = overrides.lines ?? [allocatedLine("il-1", [{ source: sourceLineSnapshot() }])];
  return new Invoice({
    id: overrides.id ?? "invoice-1",
    direction: overrides.direction ?? "sale",
    counterparty: new PartySnapshot(overrides.counterparty ?? { partyId: "party-1", name: "ACME" }),
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    issuerSnapshot:
      overrides.issuerSnapshot === undefined
        ? { taxId: "RUT-1", name: "Issuer SA" }
        : overrides.issuerSnapshot,
    seriesId: overrides.seriesId ?? null,
    supplierVoucher: overrides.supplierVoucher,
    lines,
    status: overrides.status,
    revision: overrides.revision,
  });
}

export { CommercialCalculation, CommercialCalculationError };
