import { Money } from "@pazos-dev/money";

import type { Invoice, Note, PaymentObligation } from "../../domain/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";

const COST_RECORDED_TOPIC = "billing.cost-recorded";

export function buildNoteOutboxMessage(
  note: Note,
  obligation: PaymentObligation,
  dueDate: string,
): OutboxMessageRequest {
  const isCredit = note.kind === "credit";
  return {
    id: `${isCredit ? "credit-note-issued" : "debit-note-issued"}:${note.id}`,
    topic: isCredit ? "billing.credit-note-issued" : "billing.debit-note-issued",
    aggregateId: note.id,
    idempotencyKey: `${isCredit ? "credit-note" : "debit-note"}:${note.id}:issued`,
    payload: {
      payloadVersion: 1,
      noteId: note.id,
      kind: note.kind,
      status: note.status,
      direction: note.direction,
      sourceInvoiceId: note.sourceInvoiceId,
      seriesId: note.seriesId,
      number: note.number,
      issuedAt: note.issuedAt.toISOString(),
      accountingDate: note.accountingDate,
      dueDate,
      reason: note.reason,
      actorId: note.actorId,
      returnId: note.returnId,
      currency: { code: note.currency.code, scale: note.currency.scale },
      counterparty: {
        partyId: note.counterparty.partyId,
        name: note.counterparty.name,
        taxId: note.counterparty.taxId,
        taxCondition: note.counterparty.taxCondition,
        address: note.counterparty.address,
      },
      issuerSnapshot: note.issuerSnapshot.value,
      supplierVoucher:
        note.supplierVoucher === null
          ? null
          : {
              typeCode: note.supplierVoucher.typeCode,
              series: note.supplierVoucher.series,
              number: note.supplierVoucher.number,
            },
      totals: {
        net: moneyPayload(note.totals.net),
        taxes: moneyPayload(note.totals.taxes),
        total: moneyPayload(note.totals.total),
      },
      obligations: [
        {
          id: obligation.id,
          sequence: obligation.sequence,
          direction: obligation.direction,
          partyId: obligation.partyId,
          dueDate: obligation.dueDate,
          kind: obligation.kind,
          amount: moneyPayload(obligation.amount),
        },
      ],
      lines: note.lines.map((line) => ({
        invoiceLineId: line.invoiceLineId,
        kind: line.snapshot.kind,
        sellableId: line.snapshot.sellableId,
        description: line.snapshot.description,
        sourceLineTotal: moneyPayload(line.sourceLineTotal),
        amount: line.amount.toDecimal(),
        net: moneyPayload(line.net),
        totalTax: moneyPayload(line.totalTax),
        total: moneyPayload(line.total),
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
      })),
    },
  };
}

export function buildPurchaseNoteCostOutboxMessage(
  note: Note,
  sourceInvoice: Invoice,
): OutboxMessageRequest | null {
  const deltas = new Map<
    string,
    { purchaseId: string; purchaseLineId: string; minorUnits: bigint }
  >();
  for (const line of note.lines) {
    const invoiceLine = sourceInvoice.lines.find(
      (candidate) => candidate.lineId === line.invoiceLineId,
    );
    if (invoiceLine === undefined) {
      throw new Error(`invariant: source invoice line ${line.invoiceLineId} is missing`);
    }
    const costTax = line.taxes
      .filter((tax) => tax.purchaseTreatment === "cost")
      .reduce((sum, tax) => sum + tax.amount.minorUnits, 0n);
    const costPortion = line.net.minorUnits + costTax;
    if (costPortion <= 0n) continue;
    const sources = invoiceLine.sources.filter((source) => source.sourceType === "purchase");
    if (sources.length === 0) continue;
    const weights = sources.map((source) => source.total.minorUnits);
    if (weights.some((weight) => weight <= 0n)) {
      throw new Error("invariant: purchase invoice source has no positive amount");
    }
    const parts = Money.fromMinorUnits(costPortion, note.currency).allocate(weights);
    sources.forEach((source, index) => {
      const part = parts[index];
      if (part === undefined) {
        throw new Error("invariant: cost allocation returned fewer parts than sources");
      }
      const key = `${source.sourceId}\u0000${source.sourceLineId}`;
      const known = deltas.get(key);
      const signed = note.kind === "credit" ? -part.minorUnits : part.minorUnits;
      if (known === undefined) {
        deltas.set(key, {
          purchaseId: source.sourceId,
          purchaseLineId: source.sourceLineId,
          minorUnits: signed,
        });
      } else {
        known.minorUnits += signed;
      }
    });
  }
  if (deltas.size === 0) return null;
  const ordered = [...deltas.values()].toSorted((left, right) => {
    const leftKey = `${left.purchaseId}\u0000${left.purchaseLineId}`;
    const rightKey = `${right.purchaseId}\u0000${right.purchaseLineId}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
  const totalMinor = ordered.reduce((sum, entry) => sum + entry.minorUnits, 0n);
  const totalDelta = Money.fromMinorUnits(totalMinor, note.currency);
  return {
    id: `cost-recorded:${note.id}`,
    topic: COST_RECORDED_TOPIC,
    aggregateId: note.id,
    idempotencyKey: `note:${note.id}:cost-recorded`,
    payload: {
      payloadVersion: 1,
      kind: note.kind === "credit" ? "purchase-credit-note" : "purchase-debit-note",
      noteId: note.id,
      sourceInvoiceId: note.sourceInvoiceId,
      reason: note.reason,
      actorId: note.actorId,
      occurredAt: note.issuedAt.toISOString(),
      currency: { code: note.currency.code, scale: note.currency.scale },
      delta: moneyPayload(totalDelta),
      lines: ordered.map((entry) => ({
        purchaseId: entry.purchaseId,
        purchaseLineId: entry.purchaseLineId,
        delta: moneyPayload(Money.fromMinorUnits(entry.minorUnits, note.currency)),
      })),
    },
  };
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}
