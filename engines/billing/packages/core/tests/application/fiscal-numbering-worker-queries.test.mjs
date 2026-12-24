import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  FiscalCommands,
  FiscalError,
  FiscalOperation,
  FiscalQueries,
} from "../../dist/index.js";
import { createFakeFiscalDocuments, createFakeFiscalPort } from "../support/fiscal-fakes.mjs";
import { createNoteEnvironment } from "../support/notes-fixtures.mjs";
import { confirmedSale, createDraft, draftDto, issueDraft } from "../support/invoicing-app.mjs";

const CLOCK = { now: () => new Date("2026-03-15T12:00:00.000Z") };

function workerContext(env, documents, port) {
  return {
    reader: env.invoicing.fiscalOperationReader,
    writer: env.invoicing.fiscalOperationWriter,
    documents,
    invoices: env.invoicing.invoiceReader,
    notes: env.notes.noteReader,
    series: env.invoicing.documentSeriesReader,
    port,
  };
}

test("fiscal numbering: external authorization completes number once and duplicate conflicts", async () => {
  const env = createNoteEnvironment();
  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-invoice",
    fiscalRequired: true,
  });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "series-ext",
    documentType: "sale-invoice",
    seriesCode: "E",
    numbering: "external",
  });
  await confirmedSale(env.sales, "sale-1");
  await confirmedSale(env.sales, "sale-2");
  await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({ id: "inv-ext-1", sourceId: "sale-1", seriesId: "series-ext" }),
  );
  await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({ id: "inv-ext-2", sourceId: "sale-2", seriesId: "series-ext" }),
  );
  const first = await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-ext-1",
    { idempotencyKey: "key-1", paymentPlan: { dueDate: "2026-04-01" } },
  );
  assert.equal(first.number, null);
  await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-ext-2",
    { idempotencyKey: "key-2", paymentPlan: { dueDate: "2026-04-01" } },
  );
  const documents = createFakeFiscalDocuments([
    {
      documentId: "inv-ext-1",
      documentKind: "sale-invoice",
      seriesId: "series-ext",
      seriesCode: "E",
      numbering: "external",
      number: null,
    },
    {
      documentId: "inv-ext-2",
      documentKind: "sale-invoice",
      seriesId: "series-ext",
      seriesCode: "E",
      numbering: "external",
      number: null,
    },
  ]);
  const reader = env.invoicing.fiscalOperationReader;
  const writer = env.invoicing.fiscalOperationWriter;
  await FiscalCommands.markFiscalRequesting(reader, writer, "inv-ext-1");
  const authorizedAt = new Date("2026-03-16T10:00:00.000Z");
  const authorized = await FiscalCommands.recordFiscalAuthorization(
    reader,
    writer,
    documents.documents,
    "inv-ext-1",
    { authorizationCode: "F-1", authorizedAt, number: 101 },
  );
  assert.equal(authorized.status, "authorized");
  assert.equal(authorized.fiscalNumber, 101);
  assert.equal(documents.stateOf("inv-ext-1", "sale-invoice").number, 101);
  const again = await FiscalCommands.recordFiscalAuthorization(
    reader,
    writer,
    documents.documents,
    "inv-ext-1",
    { authorizationCode: "F-1", authorizedAt, number: 101 },
  );
  assert.equal(again.fiscalNumber, 101);
  assert.equal(documents.stateOf("inv-ext-1", "sale-invoice").number, 101);

  await FiscalCommands.markFiscalRequesting(reader, writer, "inv-ext-2");
  const beforeConflict = env.snapshot();
  await assert.rejects(
    () =>
      FiscalCommands.recordFiscalAuthorization(reader, writer, documents.documents, "inv-ext-2", {
        authorizationCode: "F-2",
        authorizedAt,
        number: 101,
      }),
    (error) => error instanceof FiscalError && error.name === "FiscalDuplicateNumberError",
  );
  env.restore(beforeConflict);
  assert.equal(documents.stateOf("inv-ext-2", "sale-invoice").number, null);
  assert.equal((await FiscalQueries.getFiscalStatus(reader, "inv-ext-2")).status, "requesting");
});

test("fiscal worker protocol: query first, timeout stays requesting and lost response reconciles", async () => {
  const env = createNoteEnvironment();
  await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
    documentKind: "sale-invoice",
    fiscalRequired: true,
  });
  await DocumentSeriesCommands.register(env.invoicing.documentSeriesWriter, {
    id: "series-ext",
    documentType: "sale-invoice",
    seriesCode: "E",
    numbering: "external",
  });
  await confirmedSale(env.sales, "sale-1");
  await createDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    draftDto({ id: "inv-ext", sourceId: "sale-1", seriesId: "series-ext" }),
  );
  await issueDraft(
    env.invoicing,
    env.sales,
    env.purchases,
    env.invoiceIdempotency,
    CLOCK,
    "inv-ext",
    { idempotencyKey: "issue-ext", paymentPlan: { dueDate: "2026-04-01" } },
  );
  const documents = createFakeFiscalDocuments([
    {
      documentId: "inv-ext",
      documentKind: "sale-invoice",
      seriesId: "series-ext",
      seriesCode: "E",
      numbering: "external",
      number: null,
    },
  ]);
  const fakePort = createFakeFiscalPort({
    query: [
      { status: "pending" },
      { status: "pending" },
      {
        status: "authorized",
        authorizationCode: "F-1",
        authorizedAt: new Date("2026-03-16T11:00:00.000Z"),
        number: 200,
      },
    ],
    request: [
      { status: "pending" },
      {
        status: "pending",
      },
    ],
  });
  const context = workerContext(env, documents.documents, fakePort.port);

  const first = await FiscalCommands.processFiscalOperation(context, "inv-ext");
  assert.equal(first.status, "requesting");
  assert.equal(first.attempts, 1);
  assert.equal(first.lastError, "fiscal authorization pending");
  assert.deepEqual(fakePort.queryCalls, ["inv-ext"]);
  assert.equal(fakePort.requestCalls.length, 1);
  assert.equal(fakePort.requestCalls[0].operationId, "inv-ext");
  assert.equal(fakePort.requestCalls[0].number, null);
  assert.equal(fakePort.requestCalls[0].seriesCode, "E");
  assert.equal(documents.stateOf("inv-ext", "sale-invoice").number, null);

  const second = await FiscalCommands.processFiscalOperation(context, "inv-ext");
  assert.equal(second.status, "requesting");
  assert.equal(second.attempts, 2);
  assert.equal(fakePort.requestCalls.length, 2);
  assert.equal(fakePort.requestCalls[0].operationId, fakePort.requestCalls[1].operationId);

  const third = await FiscalCommands.processFiscalOperation(context, "inv-ext");
  assert.equal(third.status, "authorized");
  assert.equal(third.fiscalNumber, 200);
  assert.equal(fakePort.requestCalls.length, 2);
  assert.equal(documents.stateOf("inv-ext", "sale-invoice").number, 200);
  assert.equal((await env.invoicing.invoiceReader.list({}, null, 10)).length, 1);
});

test("fiscal queries: keyset pagination and status/kind filters", async () => {
  const env = createNoteEnvironment();
  for (const [documentKind, id] of [
    ["sale-invoice", "doc-b"],
    ["purchase-invoice", "doc-a"],
    ["sale-invoice", "doc-c"],
    ["sale-credit-note", "doc-d"],
  ]) {
    await FiscalCommands.setFiscalSetting(env.invoicing.fiscalSettingWriter, {
      documentKind,
      fiscalRequired: false,
    });
    const inserted = new FiscalOperation({
      operationId: id,
      documentId: id,
      documentKind,
      status: "pending",
    });
    await env.invoicing.fiscalOperationWriter.insert(inserted);
  }
  const first = await FiscalQueries.listFiscalOperations(env.invoicing.fiscalOperationReader, {
    limit: 2,
  });
  assert.deepEqual(
    first.items.map((item) => item.operationId),
    ["doc-a", "doc-b"],
  );
  assert.equal(first.nextCursor, "doc-b");
  const second = await FiscalQueries.listFiscalOperations(env.invoicing.fiscalOperationReader, {
    limit: 2,
    after: first.nextCursor,
  });
  assert.deepEqual(
    second.items.map((item) => item.operationId),
    ["doc-c", "doc-d"],
  );
  assert.equal(second.nextCursor, null);
  const kind = await FiscalQueries.listFiscalOperations(env.invoicing.fiscalOperationReader, {
    limit: 10,
    documentKind: "sale-credit-note",
  });
  assert.deepEqual(
    kind.items.map((item) => item.operationId),
    ["doc-d"],
  );
  const status = await FiscalQueries.listFiscalOperations(env.invoicing.fiscalOperationReader, {
    limit: 10,
    status: "authorized",
  });
  assert.deepEqual(status.items, []);
});
