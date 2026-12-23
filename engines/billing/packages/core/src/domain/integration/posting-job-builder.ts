import { Money } from "@pazos-dev/money";
import type { Currency, ExchangeRate } from "@pazos-dev/money";

import type { PriceConversionSnapshot } from "../calculation/index.js";
import type { Invoice, Note, SourceUsageTax } from "../invoicing/index.js";
import { IntegrationError } from "./errors.js";
import { PostingJob, postingFactId, type PostingDocumentKind } from "./posting-job.js";
import { PostingJobLine, type PostingRole, type PostingSide } from "./posting-job-line.js";

interface TaxTotal {
  readonly taxDefinitionId: string;
  readonly code: string;
  readonly name: string;
  readonly amount: bigint;
}

/** Construye el PostingJob congelado de una factura o nota emitida con asientos balanceados. */
export class PostingJobBuilder {
  private constructor() {}

  static fromInvoice(invoice: Invoice): PostingJob {
    if (invoice.status !== "issued" || invoice.accountingDate === null) {
      throw IntegrationError.invalidJob("only issued invoices produce posting jobs");
    }
    const kind: PostingDocumentKind =
      invoice.direction === "sale" ? "sale-invoice" : "purchase-invoice";
    const currency = invoice.currency;
    const taxTotals = aggregateTaxes(
      invoice.lines.map((line) => line.taxes),
      (tax) => invoice.direction === "sale" || tax.purchaseTreatment === "credit",
    );
    const recoverable = sumTaxes(taxTotals);
    const cost = invoice.totals.total.minorUnits - recoverable;
    const lines: PostingJobLine[] = [];
    if (invoice.direction === "sale") {
      push(
        lines,
        "accounts-receivable",
        "debit",
        invoice.totals.total.minorUnits,
        currency,
        "Accounts receivable",
      );
      push(
        lines,
        "sales-revenue",
        "credit",
        invoice.totals.net.minorUnits,
        currency,
        "Sales revenue",
      );
      pushTaxes(lines, taxTotals, "credit", "output-tax", currency);
    } else {
      push(lines, "purchase-cost", "debit", cost, currency, "Purchase cost");
      pushTaxes(lines, taxTotals, "debit", "input-tax", currency);
      push(
        lines,
        "accounts-payable",
        "credit",
        invoice.totals.total.minorUnits,
        currency,
        "Accounts payable",
      );
    }
    return new PostingJob({
      factId: postingFactId(kind, invoice.id),
      documentId: invoice.id,
      documentKind: kind,
      accountingDate: invoice.accountingDate,
      currency,
      rates: extractRates(invoice.lines.map((line) => line.snapshot.price.conversion)),
      description: `${documentLabel(kind)} ${invoice.id}`,
      lines,
    });
  }

  static fromNote(note: Note): PostingJob {
    const kind = noteKind(note);
    const currency = note.currency;
    const taxTotals = aggregateTaxes(
      note.lines.map((line) => line.taxes),
      (tax) => note.direction === "sale" || tax.purchaseTreatment === "credit",
    );
    const recoverable = sumTaxes(taxTotals);
    const net = note.totals.net.minorUnits;
    const total = note.totals.total.minorUnits;
    const lines: PostingJobLine[] = [];
    if (note.direction === "sale" && note.kind === "credit") {
      push(lines, "sales-revenue", "debit", net, currency, "Sales revenue");
      pushTaxes(lines, taxTotals, "debit", "output-tax", currency);
      push(lines, "accounts-receivable", "credit", total, currency, "Accounts receivable");
    } else if (note.direction === "sale") {
      push(lines, "accounts-receivable", "debit", total, currency, "Accounts receivable");
      push(lines, "sales-revenue", "credit", net, currency, "Sales revenue");
      pushTaxes(lines, taxTotals, "credit", "output-tax", currency);
    } else if (note.kind === "credit") {
      push(lines, "accounts-payable", "debit", total, currency, "Accounts payable");
      push(lines, "purchase-cost", "credit", total - recoverable, currency, "Purchase cost");
      pushTaxes(lines, taxTotals, "credit", "input-tax", currency);
    } else {
      push(lines, "purchase-cost", "debit", total - recoverable, currency, "Purchase cost");
      pushTaxes(lines, taxTotals, "debit", "input-tax", currency);
      push(lines, "accounts-payable", "credit", total, currency, "Accounts payable");
    }
    return new PostingJob({
      factId: postingFactId(kind, note.id),
      documentId: note.id,
      documentKind: kind,
      accountingDate: note.accountingDate,
      currency,
      rates: extractRates(note.lines.map((line) => line.snapshot.price.conversion)),
      description: `${documentLabel(kind)} ${note.id}`,
      lines,
    });
  }
}

function noteKind(note: Note): PostingDocumentKind {
  const direction = note.direction === "sale" ? "sale" : "purchase";
  return `${direction}-${note.kind === "credit" ? "credit" : "debit"}-note`;
}

function documentLabel(kind: PostingDocumentKind): string {
  switch (kind) {
    case "sale-invoice":
      return "Sale invoice";
    case "purchase-invoice":
      return "Purchase invoice";
    case "sale-credit-note":
      return "Sale credit note";
    case "sale-debit-note":
      return "Sale debit note";
    case "purchase-credit-note":
      return "Purchase credit note";
    case "purchase-debit-note":
      return "Purchase debit note";
  }
}

function aggregateTaxes(
  groups: readonly (readonly SourceUsageTax[])[],
  include: (tax: SourceUsageTax) => boolean,
): readonly TaxTotal[] {
  const totals = new Map<string, { code: string; name: string; amount: bigint }>();
  for (const group of groups) {
    for (const tax of group) {
      if (!include(tax)) continue;
      const known = totals.get(tax.taxDefinitionId);
      if (known === undefined) {
        totals.set(tax.taxDefinitionId, {
          code: tax.code,
          name: tax.name,
          amount: tax.amount.minorUnits,
        });
      } else {
        known.amount += tax.amount.minorUnits;
      }
    }
  }
  return [...totals.entries()]
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([taxDefinitionId, entry]) => ({
      taxDefinitionId,
      code: entry.code,
      name: entry.name,
      amount: entry.amount,
    }));
}

function sumTaxes(taxes: readonly TaxTotal[]): bigint {
  return taxes.reduce((sum, tax) => sum + tax.amount, 0n);
}

function pushTaxes(
  lines: PostingJobLine[],
  taxes: readonly TaxTotal[],
  side: PostingSide,
  role: PostingRole,
  currency: Currency,
): void {
  for (const tax of taxes) {
    push(lines, role, side, tax.amount, currency, `${tax.code} ${tax.name}`);
  }
}

function push(
  lines: PostingJobLine[],
  role: PostingRole,
  side: PostingSide,
  minorUnits: bigint,
  currency: Currency,
  description: string,
): void {
  if (minorUnits < 0n) {
    throw IntegrationError.invalidJob(`negative posting amount for ${role}`);
  }
  if (minorUnits === 0n) return;
  lines.push(
    new PostingJobLine({
      role,
      side,
      amount: Money.fromMinorUnits(minorUnits, currency),
      description,
    }),
  );
}

function extractRates(
  conversions: readonly (PriceConversionSnapshot | null)[],
): readonly ExchangeRate[] {
  const rates = new Map<string, ExchangeRate>();
  for (const conversion of conversions) {
    if (conversion === null) continue;
    const rate = conversion.exchangeRate;
    rates.set(JSON.stringify(rate.toJSON()), rate);
  }
  return [...rates.entries()]
    .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, rate]) => rate);
}
