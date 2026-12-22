import test from "node:test";
import assert from "node:assert/strict";

import { DocumentSeriesCommands, FiscalCommands, FiscalError } from "../../dist/index.js";
import { amount } from "../support/fixtures.mjs";
import { createFakeFiscalDocuments } from "../support/fiscal-fakes.mjs";
import {
  createNoteEnvironment,
  issueCreditNote,
  noteInput,
  registerSaleNoteSeries,
} from "../support/notes-fixtures.mjs";
import { confirmedSale, createDraft, draftDto, issueDraft } from "../support/invoicing-app.mjs";

const CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

test("fiscal transitions: requesting, authorization, rejection, replay, conflicts and unchanged commercial state", async () => {
  const env = createNoteEnvironment();
  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-invoice",
    fiscalRequired: true,
  });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "series-int",
    documentType: "sale-invoice",
    seriesCode: "A",
    numbering: "internal",
    rangeFrom: 1,
    rangeTo: 9,
  });
  await confirmedSale(env.sales, "sale-1");
  await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({ id: "inv-1", sourceId: "sale-1", seriesId: "series-int" }),
  );
  const issued = await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-1",
    { idempotencyKey: "issue-1", paymentPlan: { dueDate: "2026-04-01" } },
  );
  assert.equal(issued.number, 1);
  const documents = createFakeFiscalDocuments([
    {
      documentId: "inv-1",
      documentKind: "sale-invoice",
      seriesId: "series-int",
      seriesCode: "A",
      numbering: "internal",
      number: 1,
    },
  ]);
  const reader = env.invoicing.fiscalOperationReader;
  const writer = env.invoicing.fiscalOperationWriter;
  const requesting = await FiscalCommands.markFiscalRequesting(reader, writer, "inv-1");
  assert.equal(requesting.status, "requesting");
  assert.equal(requesting.attempts, 0);
  const again = await FiscalCommands.markFiscalRequesting(reader, writer, "inv-1");
  assert.equal(again.status, "requesting");

  const authorizedAt = new Date("2026-03-16T09:00:00.000Z");
  const authorized = await FiscalCommands.recordFiscalAuthorization(
    reader,
    writer,
    documents.documents,
    "inv-1",
    {
      authorizationCode: "AUTH-1",
      authorizedAt,
      evidence: { provider: "fake", receipt: "r-1" },
    },
  );
  assert.equal(authorized.status, "authorized");
  assert.equal(authorized.authorizationCode, "AUTH-1");
  assert.equal(authorized.fiscalNumber, 1);
  assert.deepEqual(authorized.evidence, { provider: "fake", receipt: "r-1" });
  const replay = await FiscalCommands.recordFiscalAuthorization(
    reader,
    writer,
    documents.documents,
    "inv-1",
    {
      authorizationCode: "AUTH-1",
      authorizedAt: new Date(authorizedAt.getTime()),
      number: 1,
      evidence: { receipt: "r-1", provider: "fake" },
    },
  );
  assert.equal(replay.fiscalNumber, 1);
  assert.equal(
    await FiscalCommands.recordFiscalAuthorization(reader, writer, documents.documents, "inv-1", {
      authorizationCode: "OTHER",
      authorizedAt,
      evidence: { provider: "fake", receipt: "r-1" },
    }).then(
      () => "resolved",
      (error) => error.name,
    ),
    "FiscalResultConflictError",
  );
  await assert.rejects(
    () =>
      FiscalCommands.recordFiscalAuthorization(reader, writer, documents.documents, "inv-1", {
        authorizationCode: "AUTH-1",
        authorizedAt,
        number: 2,
      }),
    (error) => error instanceof FiscalError && error.name === "FiscalNumberConflictError",
  );
  await assert.rejects(
    () => FiscalCommands.recordFiscalRejection(reader, writer, "inv-1", { reason: "late" }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );

  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-credit-note",
    fiscalRequired: true,
  });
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
  const noteBefore = await env.notes.noteReader.findById("cn-1");
  const invoiceBefore = await env.invoicing.invoiceReader.findById("inv-1");
  await FiscalCommands.markFiscalRequesting(reader, writer, "cn-1");
  const rejected = await FiscalCommands.recordFiscalRejection(reader, writer, "cn-1", {
    reason: "invalid recipient",
    code: "E02",
    evidence: { provider: "fake" },
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.lastError, "invalid recipient");
  assert.equal(rejected.rejectionCode, "E02");
  assert.equal(rejected.fiscalNumber, null);
  assert.equal(await env.notes.noteReader.findById("cn-1"), noteBefore);
  assert.equal(await env.invoicing.invoiceReader.findById("inv-1"), invoiceBefore);
  assert.equal(
    (
      await FiscalCommands.recordFiscalRejection(reader, writer, "cn-1", {
        reason: "invalid recipient",
        code: "E02",
        evidence: { provider: "fake" },
      })
    ).status,
    "rejected",
  );
  await assert.rejects(
    () => FiscalCommands.recordFiscalRejection(reader, writer, "cn-1", { reason: "other" }),
    (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
  );
});
