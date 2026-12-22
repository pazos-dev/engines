import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalQueries } from "../../dist/index.js";
import { amount } from "../support/fixtures.mjs";
import {
  createNoteEnvironment,
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerSaleNoteSeries,
} from "../support/notes-fixtures.mjs";
import { issuanceContext, issueDraft } from "../support/invoicing-app.mjs";
import { createFakeSales, createFakeIdempotency } from "../support/sales-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { confirmedSale, createDraft, draftDto } from "../support/invoicing-app.mjs";
import { InvoiceCommands } from "../../dist/index.js";

const CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

test("fiscal settings and issuance: default not-required, required creates pending operation and outbox", async () => {
  const env = createNoteEnvironment();
  assert.deepEqual(
    await FiscalQueries.getFiscalSetting(env.invoicing.fiscalSettingReader, "sale-invoice"),
    { documentKind: "sale-invoice", fiscalRequired: false },
  );
  await issuedSaleInvoice(env, { invoiceId: "inv-default", saleId: "sale-1" });
  const defaultStatus = await FiscalQueries.getFiscalStatus(
    env.invoicing.fiscalOperationReader,
    "inv-default",
  );
  assert.equal(defaultStatus.status, "not-required");
  assert.equal(defaultStatus.attempts, 0);
  assert.equal(
    env.invoicing.outboxMessages.some(
      (message) => message.topic === "billing.fiscal-authorization-requested",
    ),
    false,
  );
  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-invoice",
    fiscalRequired: true,
  });
  assert.equal(
    (await FiscalQueries.getFiscalSetting(env.invoicing.fiscalSettingReader, "sale-invoice"))
      .fiscalRequired,
    true,
  );
  assert.equal(
    (await FiscalQueries.listFiscalSettings(env.invoicing.fiscalSettingReader)).length,
    1,
  );

  await confirmedSale(env.sales, "sale-2");
  await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({ id: "inv-required", sourceId: "sale-2" }),
  );
  await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-required",
    { idempotencyKey: "issue-required", paymentPlan: { dueDate: "2026-04-01" } },
  );
  const requiredStatus = await FiscalQueries.getFiscalStatus(
    env.invoicing.fiscalOperationReader,
    "inv-required",
  );
  assert.equal(requiredStatus.status, "pending");
  assert.equal(requiredStatus.operationId, "inv-required");
  assert.equal(requiredStatus.documentId, "inv-required");
  assert.equal(requiredStatus.documentKind, "sale-invoice");
  const message = env.invoicing.outboxMessages.find(
    (entry) => entry.topic === "billing.fiscal-authorization-requested",
  );
  assert.ok(message);
  assert.equal(message.aggregateId, "inv-required");
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.operationId, "inv-required");
  assert.equal(message.payload.documentKind, "sale-invoice");
  assert.equal(message.payload.lines.length, 1);
  assert.equal(message.payload.lines[0].taxes.length, 1);
  assert.equal(message.payload.totals.total.minorUnits, "1089");
});

test("fiscal issuance: note operation uses setting by document kind and rollback leaves nothing", async () => {
  const env = createNoteEnvironment();
  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-credit-note",
    fiscalRequired: true,
  });
  await issuedSaleInvoice(env, { invoiceId: "inv-1", saleId: "sale-1" });
  await registerSaleNoteSeries(env, { id: "credit-series", documentType: "sale-credit-note" });
  const note = await issueCreditNote(
    env,
    noteInput({
      id: "cn-1",
      invoiceId: "inv-1",
      seriesId: "credit-series",
      amount: amount("5.00"),
      idempotencyKey: "cn-key",
    }),
  );
  assert.equal(note.id, "cn-1");
  const noteStatus = await FiscalQueries.getFiscalStatus(
    env.invoicing.fiscalOperationReader,
    "cn-1",
  );
  assert.equal(noteStatus.status, "pending");
  assert.equal(noteStatus.documentKind, "sale-credit-note");
  const noteMessage = env.invoicing.outboxMessages.find(
    (entry) =>
      entry.topic === "billing.fiscal-authorization-requested" && entry.aggregateId === "cn-1",
  );
  assert.ok(noteMessage);
  assert.equal(noteMessage.payload.seriesCode, "NC");
  assert.equal(noteMessage.payload.number, 1);

  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  const idempotency = createFakeIdempotency();
  await FiscalCommands.setFiscalSetting(invoicing.fiscalSettingWriter, {
    documentKind: "sale-invoice",
    fiscalRequired: true,
  });
  await confirmedSale(sales, "sale-rollback");
  await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({
      id: "inv-rollback",
      sourceId: "sale-rollback",
    }),
  );
  const failingFiscal = {
    async insert() {
      throw new Error("fiscal insert failed");
    },
  };
  const savedInvoicing = invoicing.snapshot();
  const savedIdempotency = idempotency.snapshot();
  await assert.rejects(
    () =>
      InvoiceCommands.issueInvoice(
        {
          ...issuanceContext(invoicing, sales, purchases, idempotency, CLOCK),
          fiscalOperations: failingFiscal,
        },
        "inv-rollback",
        { idempotencyKey: "rollback-key", paymentPlan: { dueDate: "2026-04-01" } },
      ),
    /fiscal insert failed/,
  );
  invoicing.restore(savedInvoicing);
  idempotency.restore(savedIdempotency);
  assert.equal((await invoicing.invoiceReader.findById("inv-rollback")).status, "draft");
  assert.equal(invoicing.fiscal.operations.size, 0);
  assert.equal(invoicing.outboxMessages.length, 0);
  assert.equal(invoicing.obligations.size, 0);
});
