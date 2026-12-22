import { NoteCommands } from "@pazos-dev/billing-core";
import {
  confirmedPurchase,
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./invoicing.mjs";
import { dec, money } from "./sales.mjs";

const CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

export function noteContext(db, overrides = {}) {
  return {
    invoices: db.invoiceReader,
    notes: db.noteReader,
    noteWriter: db.noteWriter,
    series: db.documentSeriesReader,
    numbering: db.documentSeriesNumbering,
    creditAccumulator: db.creditAccumulatorStore,
    obligations: db.obligationWriter,
    outbox: db.outbox,
    idempotency: db.idempotency,
    clock: overrides.clock ?? CLOCK,
    returns: db.returnReader,
    postingJobs: db.postingJobWriter,
    fiscalSettings: db.fiscalSettingReader,
    fiscalOperations: db.fiscalOperationWriter,
  };
}

export async function issuedSaleInvoice(db, scope, overrides = {}) {
  const saleId = overrides.saleId ?? "sale-1";
  await confirmedSale(db, scope, saleId, {
    quantity: overrides.saleQuantity ?? dec("1"),
    ...(overrides.saleLines === undefined ? {} : { lines: overrides.saleLines }),
    partyId: overrides.partyId ?? "party-1",
  });
  const draft = await createDraft(
    db,
    scope,
    invoiceDraft({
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
  return issueInvoice(db, scope, draft.id, {
    idempotencyKey: overrides.issueKey ?? "issue-key-1",
    clock: CLOCK,
    paymentPlan: { dueDate: "2026-04-01" },
  });
}

export async function issuedPurchaseInvoice(db, scope, overrides = {}) {
  const purchaseId = overrides.purchaseId ?? "purchase-1";
  await confirmedPurchase(db, scope, purchaseId, {
    partyId: overrides.partyId ?? "supplier-1",
    lines: overrides.purchaseLines ?? [
      {
        lineId: "l1",
        kind: "product",
        sellableId: "prod-1",
        quantity: overrides.purchaseQuantity ?? dec("2"),
        unitPrice: {
          kind: "reference",
          source: "list",
          referenceId: "list-1",
          referencePrice: money("10.00"),
        },
        taxes: overrides.taxes ?? [
          {
            status: "taxed",
            definition: {
              taxDefinitionId: "vat-21",
              code: "IVA21",
              name: "IVA 21%",
              rate: dec("0.21"),
              purchaseTreatment: "credit",
            },
          },
          {
            status: "taxed",
            definition: {
              taxDefinitionId: "perception-2",
              code: "PERCEPTION",
              name: "Perception 2%",
              rate: dec("0.02"),
              purchaseTreatment: "cost",
            },
          },
        ],
      },
    ],
  });
  const draft = await createDraft(
    db,
    scope,
    invoiceDraft({
      id: overrides.invoiceId ?? "pinv-1",
      direction: "purchase",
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
    }),
  );
  return issueInvoice(db, scope, draft.id, {
    idempotencyKey: overrides.issueKey ?? "purchase-issue-1",
    clock: CLOCK,
    paymentPlan: { dueDate: "2026-04-01" },
  });
}

export async function registerNoteSeries(db, scope, overrides = {}) {
  return registerSeries(db, scope, {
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
        amount: overrides.amount ?? money("5.00"),
      },
    ],
    idempotencyKey: overrides.idempotencyKey ?? "note-key-1",
  };
}

export function issueCreditNote(db, scope, input) {
  return db.unitOfWork.run(scope, () => NoteCommands.issueCreditNote(noteContext(db), input));
}

export function issueDebitNote(db, scope, input) {
  return db.unitOfWork.run(scope, () => NoteCommands.issueDebitNote(noteContext(db), input));
}

export { CLOCK };
