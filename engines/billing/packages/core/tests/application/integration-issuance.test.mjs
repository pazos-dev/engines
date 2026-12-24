import test from "node:test";
import assert from "node:assert/strict";

import { CreditNote, InvoiceCommands, PostingJobBuilder } from "../../dist/index.js";
import { amount } from "../support/fixtures.mjs";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeIdempotency, createFakeSales } from "../support/sales-fakes.mjs";
import { confirmedSale, createDraft, draftDto, issueDraft } from "../support/invoicing-app.mjs";
import {
  createNoteEnvironment,
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerSaleNoteSeries,
} from "../support/notes-fixtures.mjs";
import { postingMessages } from "../support/integration-app.mjs";

const CLOCK = { now: () => new Date("2026-03-15T23:30:00.000Z") };

test("posting issuance: job and outbox are atomic and idempotent, rollback leaves nothing", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  assert.equal(env.invoicing.posting.jobs.size, 1);
  assert.equal(postingMessages(env.invoicing).length, 1);
  const first = await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-1",
    { idempotencyKey: "issue-1", paymentPlan: { dueDate: "2026-04-01" } },
  );
  assert.equal(first.id, "inv-1");
  assert.equal(env.invoicing.posting.jobs.size, 1);
  assert.equal(postingMessages(env.invoicing).length, 1);
  assert.equal(env.invoicing.stats.invoiceIssues, 1);

  await registerSaleNoteSeries(env, { id: "credit-series", documentType: "sale-credit-note" });
  await issueCreditNote(
    env,
    noteInput({
      id: "cn-1",
      invoiceId: "inv-1",
      seriesId: "credit-series",
      amount: amount("5.00"),
      idempotencyKey: "cn-key",
    }),
  );
  assert.equal(env.invoicing.posting.jobs.size, 2);
  assert.equal(postingMessages(env.invoicing).length, 2);
  await issueCreditNote(
    env,
    noteInput({
      id: "cn-1",
      invoiceId: "inv-1",
      seriesId: "credit-series",
      amount: amount("5.00"),
      idempotencyKey: "cn-key",
    }),
  );
  assert.equal(env.invoicing.posting.jobs.size, 2);
  assert.equal(postingMessages(env.invoicing).length, 2);

  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const idempotency = createFakeIdempotency();
  await confirmedSale(sales, "sale-rollback");
  const draft = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({ id: "inv-rollback", sourceId: "sale-rollback" }),
  );
  const invoicingBefore = invoicing.snapshot();
  const idempotencyBefore = idempotency.snapshot();
  const failingPosting = {
    ...invoicing.postingJobWriter,
    async insert() {
      throw new Error("posting insert failed");
    },
  };
  await assert.rejects(
    () =>
      InvoiceCommands.issueInvoice(
        {
          invoices: invoicing.invoiceReader,
          invoiceWriter: invoicing.invoiceWriter,
          sales: sales.saleReader,
          purchases: purchases.purchaseReader,
          series: invoicing.documentSeriesReader,
          numbering: invoicing.documentSeriesNumbering,
          usage: invoicing.usageStore,
          obligations: invoicing.obligationWriter,
          idempotency,
          outbox: invoicing.outbox,
          postingJobs: failingPosting,
          fiscalSettings: invoicing.fiscalSettingReader,
          fiscalOperations: invoicing.fiscalOperationWriter,
          clock: CLOCK,
        },
        draft.id,
        { idempotencyKey: "k-rollback", paymentPlan: { dueDate: "2026-04-01" } },
      ),
    /posting insert failed/,
  );
  invoicing.restore(invoicingBefore);
  idempotency.restore(idempotencyBefore);
  assert.equal((await invoicing.invoiceReader.findById("inv-rollback")).status, "draft");
  assert.equal(invoicing.obligations.size, 0);
  assert.equal(invoicing.outboxMessages.length, 0);
  assert.equal(invoicing.posting.jobs.size, 0);

  const retried = await issueDraft(
    invoicing,
    sales,
    purchases,
    idempotency,
    CLOCK,
    "inv-rollback",
    { idempotencyKey: "k-rollback", paymentPlan: { dueDate: "2026-04-01" } },
  );
  assert.equal(retried.status, "issued");
  assert.equal(invoicing.posting.jobs.size, 1);
  assert.equal(postingMessages(invoicing).length, 1);
});

test("posting builders: invoice and credit note sharing a document id get distinct fact identities", async () => {
  const env = createNoteEnvironment();
  await issuedSaleInvoice(env, { invoiceId: "shared-1", saleId: "sale-1" });
  const invoice = env.invoicing.invoices.get("shared-1");
  await registerSaleNoteSeries(env, { id: "credit-series", documentType: "sale-credit-note" });
  await issueCreditNote(
    env,
    noteInput({
      id: "note-source",
      invoiceId: "shared-1",
      seriesId: "credit-series",
      amount: amount("5.00"),
      idempotencyKey: "same-id-note",
    }),
  );
  const issuedNote = env.notes.notes.get("note-source");
  const sameIdNote = new CreditNote({
    id: "shared-1",
    direction: issuedNote.direction,
    sourceInvoiceId: issuedNote.sourceInvoiceId,
    counterparty: issuedNote.counterparty,
    currency: issuedNote.currency,
    pricesIncludeTaxes: issuedNote.pricesIncludeTaxes,
    issuerSnapshot: issuedNote.issuerSnapshot,
    seriesId: issuedNote.seriesId,
    number: issuedNote.number,
    issuedAt: issuedNote.issuedAt,
    accountingDate: issuedNote.accountingDate,
    reason: issuedNote.reason,
    actorId: issuedNote.actorId,
    lines: issuedNote.lines,
  });
  const invoiceJob = PostingJobBuilder.fromInvoice(invoice);
  const noteJob = PostingJobBuilder.fromNote(sameIdNote);
  assert.equal(invoiceJob.documentId, "shared-1");
  assert.equal(noteJob.documentId, "shared-1");
  assert.equal(invoiceJob.factId, "sale-invoice:shared-1");
  assert.equal(noteJob.factId, "sale-credit-note:shared-1");
  assert.notEqual(noteJob.factId, invoiceJob.factId);
});
