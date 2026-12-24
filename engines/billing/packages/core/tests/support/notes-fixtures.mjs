import { Decimal } from "@pazos-dev/money";
import { DocumentSeriesCommands, NoteCommands } from "../../dist/index.js";

import { UYU, amount } from "./fixtures.mjs";
import { createFakeInvoicing } from "./invoice-fakes.mjs";
import {
  confirmedPurchase,
  confirmedSale,
  createDraft,
  draftDto,
  issueDraft,
} from "./invoicing-app.mjs";
import { createFakeReturnLookup, createFakeNotes } from "./notes-fakes.mjs";
import { purchaseLine as purchaseAppLine } from "./purchase-app-fixtures.mjs";
import { createFakePurchases } from "./purchase-fakes.mjs";
import { taxCost, taxCredit } from "./purchase-fixtures.mjs";
import { createFakeIdempotency, createFakeSales } from "./sales-fakes.mjs";

export const NOTE_CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

export function dec(text) {
  return Decimal.fromDecimal(text);
}

export function createNoteEnvironment() {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const notes = createFakeNotes();
  const returns = createFakeReturnLookup();
  const invoiceIdempotency = createFakeIdempotency();
  const clock = NOTE_CLOCK;

  const snapshot = () => ({
    sales: sales.snapshot(),
    purchases: purchases.snapshot(),
    notes: notes.snapshot(),
    returns: returns.snapshot(),
    invoiceIdempotency: invoiceIdempotency.snapshot(),
    invoicing: invoicing.snapshot(),
  });
  const restore = (saved) => {
    sales.restore(saved.sales);
    purchases.restore(saved.purchases);
    notes.restore(saved.notes);
    returns.restore(saved.returns);
    invoiceIdempotency.restore(saved.invoiceIdempotency);
    invoicing.restore(saved.invoicing);
  };
  const transaction = async (work) => {
    const saved = snapshot();
    try {
      return await work();
    } catch (error) {
      restore(saved);
      throw error;
    }
  };
  const context = {
    invoices: invoicing.invoiceReader,
    notes: notes.noteReader,
    noteWriter: notes.noteWriter,
    series: invoicing.documentSeriesReader,
    numbering: invoicing.documentSeriesNumbering,
    creditAccumulator: notes.creditAccumulator,
    obligations: invoicing.obligationWriter,
    outbox: invoicing.outbox,
    idempotency: invoiceIdempotency,
    clock,
    returns: returns.reader,
    postingJobs: invoicing.postingJobWriter,
    fiscalSettings: invoicing.fiscalSettingReader,
    fiscalOperations: invoicing.fiscalOperationWriter,
  };
  return {
    sales,
    purchases,
    invoicing,
    notes,
    returns,
    invoiceIdempotency,
    clock,
    context,
    snapshot,
    restore,
    transaction,
  };
}

export async function issuedSaleInvoice(env, overrides = {}) {
  const saleId = overrides.saleId ?? "sale-1";
  await confirmedSale(env.sales, saleId, {
    quantity: overrides.saleQuantity ?? dec("1"),
    ...(overrides.saleLines === undefined ? {} : { lines: overrides.saleLines }),
    partyId: overrides.partyId ?? "party-1",
  });
  const draft = await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({
      id: overrides.invoiceId ?? "inv-1",
      sourceId: saleId,
      counterparty: overrides.counterparty ?? {
        partyId: overrides.partyId ?? "party-1",
        name: "ACME",
      },
      quantity: overrides.invoiceQuantity ?? dec("1"),
      ...(overrides.seriesId === undefined ? {} : { seriesId: overrides.seriesId }),
    }),
  );
  return issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    env.clock,
    draft.id,
    {
      idempotencyKey: overrides.issueKey ?? "issue-1",
      paymentPlan: { dueDate: "2026-04-01" },
    },
  );
}

export async function issuedPurchaseInvoice(env, overrides = {}) {
  const purchaseId = overrides.purchaseId ?? "purchase-1";
  await confirmedPurchase(env.purchases, purchaseId, {
    partyId: overrides.partyId ?? "supplier-1",
    lines: overrides.purchaseLines ?? [
      purchaseAppLine("10.00", {
        lineId: "l1",
        quantity: overrides.purchaseQuantity ?? dec("2"),
        taxes: [taxCredit("0.21", "vat-21"), taxCost("0.02", "perception-2")],
      }),
    ],
  });
  const draft = await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({
      id: overrides.invoiceId ?? "pinv-1",
      direction: "purchase",
      sourceType: "purchase",
      sourceId: purchaseId,
      counterparty: overrides.counterparty ?? {
        partyId: overrides.partyId ?? "supplier-1",
        name: "Supplier SA",
      },
      supplierVoucher: overrides.supplierVoucher ?? {
        typeCode: "CFE",
        series: "A",
        number: "000123",
      },
      quantity: overrides.invoiceQuantity ?? dec("1"),
      ...(overrides.seriesId === undefined ? {} : { seriesId: overrides.seriesId }),
      ...(overrides.invoiceLineId === undefined ? {} : { lineId: overrides.invoiceLineId }),
    }),
  );
  return issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    env.clock,
    draft.id,
    {
      idempotencyKey: overrides.issueKey ?? "purchase-issue-1",
      paymentPlan: { dueDate: "2026-04-01" },
    },
  );
}

export async function registerSaleNoteSeries(env, overrides = {}) {
  return DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: overrides.id ?? "credit-series",
    documentType: overrides.documentType ?? "sale-credit-note",
    seriesCode: overrides.seriesCode ?? "NC",
    numbering: overrides.numbering ?? "internal",
    ...(overrides.rangeFrom === undefined ? {} : { rangeFrom: overrides.rangeFrom }),
    ...(overrides.rangeTo === undefined ? {} : { rangeTo: overrides.rangeTo }),
  });
}

export function noteInput(overrides = {}) {
  return {
    id: overrides.id ?? "note-1",
    invoiceId: overrides.invoiceId ?? "inv-1",
    reason: overrides.reason ?? "returned goods",
    actorId: overrides.actorId ?? "actor-1",
    ...(overrides.seriesId === undefined ? {} : { seriesId: overrides.seriesId }),
    ...(overrides.returnId === undefined ? {} : { returnId: overrides.returnId }),
    ...(overrides.accountingDate === undefined ? {} : { accountingDate: overrides.accountingDate }),
    ...(overrides.dueDate === undefined ? {} : { dueDate: overrides.dueDate }),
    lines: overrides.lines ?? [
      {
        invoiceLineId: overrides.invoiceLineId ?? "il-1",
        amount: overrides.amount ?? amount("5.00", overrides.currency ?? UYU),
      },
    ],
    idempotencyKey: overrides.idempotencyKey ?? "note-key-1",
  };
}

export function issueCreditNote(env, input) {
  return NoteCommands.issueCreditNote(env.context, input);
}

export function issueDebitNote(env, input) {
  return NoteCommands.issueDebitNote(env.context, input);
}
