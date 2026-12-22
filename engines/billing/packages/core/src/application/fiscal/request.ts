import type { Money } from "@pazos-dev/money";

import {
  FiscalError,
  type CommercialLineKind,
  type DocumentSeriesNumbering,
  type FiscalDocumentKind,
  type Invoice,
  type Note,
} from "../../domain/index.js";
import type { OutboxPayload } from "../shared/outbox/index.js";
import type {
  FiscalIssueLine,
  FiscalIssueParty,
  FiscalIssueRequest,
  FiscalIssueTax,
  FiscalIssueTotals,
  FiscalSeriesInfo,
} from "./ports.js";

export function buildFiscalIssueRequestFromInvoice(
  invoice: Invoice,
  series: FiscalSeriesInfo,
): FiscalIssueRequest {
  if (invoice.status !== "issued" || invoice.issuedAt === null || invoice.accountingDate === null) {
    throw FiscalError.invalidOperation(`invoice ${invoice.id} is not issued`);
  }
  const documentKind: FiscalDocumentKind =
    invoice.direction === "sale" ? "sale-invoice" : "purchase-invoice";
  const lines = invoice.lines.map((line) =>
    freezeLine({
      lineId: line.lineId,
      kind: line.snapshot.kind,
      sellableId: line.snapshot.sellableId,
      description: line.snapshot.description,
      quantity: line.quantity,
      net: line.net,
      taxes: line.taxes.map(freezeTax),
      totalTax: line.totalTax,
      total: line.total,
    }),
  );
  return freezeRequest({
    payloadVersion: 1,
    operationId: invoice.id,
    documentId: invoice.id,
    documentKind,
    seriesId: series.seriesId,
    seriesCode: series.seriesCode,
    numbering: series.numbering,
    number: invoice.number,
    issuedAt: invoice.issuedAt.toISOString(),
    accountingDate: invoice.accountingDate,
    currency: invoice.currency,
    party: freezeParty(invoice.counterparty),
    issuerSnapshot: invoice.issuerSnapshot.value,
    totals: freezeTotals(invoice.totals.net, invoice.totals.taxes, invoice.totals.total),
    lines: Object.freeze(lines),
  });
}

export function buildFiscalIssueRequestFromNote(
  note: Note,
  series: FiscalSeriesInfo,
): FiscalIssueRequest {
  const documentKind = noteDocumentKind(note);
  const lines = note.lines.map((line) =>
    freezeLine({
      lineId: line.invoiceLineId,
      kind: line.snapshot.kind,
      sellableId: line.snapshot.sellableId,
      description: line.snapshot.description,
      quantity: null,
      net: line.net,
      taxes: line.taxes.map(freezeTax),
      totalTax: line.totalTax,
      total: line.total,
    }),
  );
  return freezeRequest({
    payloadVersion: 1,
    operationId: note.id,
    documentId: note.id,
    documentKind,
    seriesId: series.seriesId,
    seriesCode: series.seriesCode,
    numbering: series.numbering,
    number: note.number,
    issuedAt: note.issuedAt.toISOString(),
    accountingDate: note.accountingDate,
    currency: note.currency,
    party: freezeParty(note.counterparty),
    issuerSnapshot: note.issuerSnapshot.value,
    totals: freezeTotals(note.totals.net, note.totals.taxes, note.totals.total),
    lines: Object.freeze(lines),
  });
}

export function fiscalDocumentKindOfNote(note: Note): FiscalDocumentKind {
  return noteDocumentKind(note);
}

/** Serializa el request congelado a JSON exacto para el payload durable del outbox. */
export function fiscalRequestPayload(request: FiscalIssueRequest): OutboxPayload {
  return {
    payloadVersion: 1,
    operationId: request.operationId,
    documentId: request.documentId,
    documentKind: request.documentKind,
    seriesId: request.seriesId,
    seriesCode: request.seriesCode,
    numbering: request.numbering,
    number: request.number,
    issuedAt: request.issuedAt,
    accountingDate: request.accountingDate,
    currency: { code: request.currency.code, scale: request.currency.scale },
    party: { ...request.party },
    issuerSnapshot: request.issuerSnapshot,
    totals: {
      net: moneyPayload(request.totals.net),
      taxes: moneyPayload(request.totals.taxes),
      total: moneyPayload(request.totals.total),
    },
    lines: request.lines.map((line) => ({
      lineId: line.lineId,
      kind: line.kind,
      sellableId: line.sellableId,
      description: line.description,
      quantity: line.quantity === null ? null : line.quantity.toDecimal(),
      net: moneyPayload(line.net),
      taxes: line.taxes.map((tax) => ({
        status: tax.status,
        taxDefinitionId: tax.taxDefinitionId,
        code: tax.code,
        name: tax.name,
        rate: tax.rate.toDecimal(),
        purchaseTreatment: tax.purchaseTreatment,
        base: moneyPayload(tax.base),
        amount: moneyPayload(tax.amount),
      })),
      totalTax: moneyPayload(line.totalTax),
      total: moneyPayload(line.total),
    })),
  };
}

function noteDocumentKind(note: Note): FiscalDocumentKind {
  if (note.direction === "sale") {
    return note.kind === "credit" ? "sale-credit-note" : "sale-debit-note";
  }
  return note.kind === "credit" ? "purchase-credit-note" : "purchase-debit-note";
}

function freezeTax(tax: FiscalIssueTax): FiscalIssueTax {
  return Object.freeze({
    status: tax.status,
    taxDefinitionId: tax.taxDefinitionId,
    code: tax.code,
    name: tax.name,
    rate: tax.rate,
    purchaseTreatment: tax.purchaseTreatment,
    base: tax.base,
    amount: tax.amount,
  });
}

function freezeLine(line: {
  readonly lineId: string;
  readonly kind: CommercialLineKind;
  readonly sellableId: string | null;
  readonly description: string | null;
  readonly quantity: FiscalIssueLine["quantity"];
  readonly net: Money;
  readonly taxes: readonly FiscalIssueTax[];
  readonly totalTax: Money;
  readonly total: Money;
}): FiscalIssueLine {
  return Object.freeze({
    ...line,
    taxes: Object.freeze([...line.taxes]),
  });
}

function freezeParty(party: {
  readonly partyId: string;
  readonly name: string;
  readonly taxId: string | null;
  readonly taxCondition: string | null;
  readonly address: string | null;
}): FiscalIssueParty {
  return Object.freeze({
    partyId: party.partyId,
    name: party.name,
    taxId: party.taxId,
    taxCondition: party.taxCondition,
    address: party.address,
  });
}

function freezeTotals(net: Money, taxes: Money, total: Money): FiscalIssueTotals {
  return Object.freeze({ net, taxes, total });
}

function freezeRequest(request: FiscalIssueRequest): FiscalIssueRequest {
  return Object.freeze(request);
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}

export type { DocumentSeriesNumbering };
