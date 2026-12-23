import { Currency, Decimal, Money } from "@pazos-dev/money";
import {
  CommercialCalculation,
  Invoice,
  InvoiceLine,
  InvoiceLineSnapshot,
  InvoiceLineSource,
  PartySnapshot,
  RoundingPolicy,
  SourceLineUsage,
} from "@pazos-dev/billing-core";

import { createPrng } from "../prng.mjs";

export const UYU = Currency.create("UYU", 2);

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function money(text) {
  return Money.fromDecimal(text, UYU);
}

export function moneyMinor(minorUnits) {
  return Money.fromMinorUnits(BigInt(minorUnits), UYU);
}

export function taxApplication(id, code, name, rate, purchaseTreatment = "credit") {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: id,
      code,
      name,
      rate: dec(rate),
      purchaseTreatment,
    },
  };
}

export function standardTaxes() {
  return [
    taxApplication("vat-21", "IVA21", "IVA 21%", "0.21"),
    taxApplication("vat-5", "IVA5", "IVA 5%", "0.05"),
  ];
}

export function generateCalcLines(prng, count) {
  const taxes = standardTaxes();
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    const kind = index % 11 === 0 ? "charge" : index % 7 === 0 ? "manual-service" : "service";
    const quantity = dec(String(prng.int(1, 8)));
    const unitPrice = {
      kind: "reference",
      source: prng.pick(["list", "offer"]),
      referenceId: `ref-${String(prng.int(1, 20))}`,
      amount: moneyMinor(prng.int(100, 250000)),
    };
    const line = {
      lineId: `l${String(index + 1)}`,
      kind,
      quantity,
      unitPrice,
      taxes,
      ...(kind === "service" ? { sellableId: `svc-${String(index % 17)}` } : {}),
      ...(kind === "service" ? {} : { description: `Line ${String(index + 1)}` }),
    };
    if (index % 4 === 0) line.lineDiscount = { kind: "rate", rate: dec("0.05") };
    else if (index % 9 === 0) {
      line.lineDiscount = { kind: "amount", amount: moneyMinor(prng.int(5, 50)) };
    }
    lines.push(line);
  }
  return lines;
}

export function buildCalcInput(lines, { pricesIncludeTaxes, taxTiming }) {
  return {
    currency: UYU,
    pricesIncludeTaxes,
    roundingPolicy: new RoundingPolicy({ mode: "HALF_UP", taxTiming }),
    globalDiscount: { kind: "rate", rate: dec("0.07") },
    lines,
  };
}

export function buildIssuedInvoiceFixture({ id, lineCount, seed }) {
  const prng = createPrng(seed);
  const rawLines = generateCalcLines(prng, lineCount);
  const calculation = CommercialCalculation.calculate(
    buildCalcInput(rawLines, { pricesIncludeTaxes: false, taxTiming: "per-line" }),
  );
  const lines = calculation.lines.map((calculated, index) => {
    const raw = rawLines[index];
    const snapshot = new InvoiceLineSnapshot({
      kind: raw.kind,
      sellableId: raw.sellableId ?? null,
      description: raw.description ?? null,
      price: calculated.price,
      lineDiscount: raw.lineDiscount ?? null,
      taxes: raw.taxes,
      stockEffect: null,
    });
    const usage = new SourceLineUsage({
      sourceType: "sale",
      sourceId: `sale-${id}`,
      sourceLineId: raw.lineId,
      currency: UYU,
      quantity: calculated.quantity,
      lineDiscount: calculated.lineDiscount,
      globalDiscount: calculated.globalDiscount,
      net: calculated.net,
      taxes: calculated.taxes,
    });
    return new InvoiceLine({
      lineId: raw.lineId,
      snapshot,
      sources: [new InvoiceLineSource(usage)],
    });
  });
  return new Invoice({
    id,
    direction: "sale",
    status: "issued",
    revision: 1,
    counterparty: new PartySnapshot({ partyId: "party-1", name: "ACME" }),
    currency: UYU,
    pricesIncludeTaxes: false,
    issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA" },
    seriesId: null,
    number: null,
    issuedAt: new Date("2026-03-15T12:00:00.000Z"),
    accountingDate: "2026-03-15",
    lines,
  });
}
