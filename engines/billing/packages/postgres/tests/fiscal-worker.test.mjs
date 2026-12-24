import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

function workerContext(db, port) {
  return {
    reader: db.fiscalOperationReader,
    writer: db.fiscalOperationWriter,
    documents: db.fiscalDocumentNumbers,
    invoices: db.invoiceReader,
    notes: db.noteReader,
    series: db.documentSeriesReader,
    port,
  };
}

function fiscalMessages(env) {
  const { admin, companyId } = env;
  return admin
    .query(
      `select aggregate_id, topic, idempotency_key, payload
         from billing.outbox_message
        where company_id = $1 and topic = 'billing.fiscal-authorization-requested'
        order by aggregate_id`,
      [companyId],
    )
    .then((result) => result.rows);
}

test("fiscal postgres: worker protocol queries first, keeps timeout requesting and reconciles", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-invoice",
        fiscalRequired: true,
      }),
    );
    await registerSeries(db, a, {
      id: "series-ext",
      documentType: "sale-invoice",
      seriesCode: "E",
      numbering: "external",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-ext",
      saleId: "sale-1",
      seriesId: "series-ext",
    });
    const queryResults = [
      { status: "pending" },
      { status: "pending" },
      { status: "authorized", authorizationCode: "F-9", authorizedAt: AUTH_AT, number: 500 },
    ];
    const requestResults = [{ status: "pending" }, { status: "pending" }];
    const requestCalls = [];
    const queryCalls = [];
    const port = {
      async requestIssue(request) {
        requestCalls.push(request);
        return requestResults.shift() ?? { status: "pending" };
      },
      async query(operationId) {
        queryCalls.push(operationId);
        return queryResults.shift() ?? { status: "pending" };
      },
    };
    const context = workerContext(db, port);
    const first = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-ext"),
    );
    assert.equal(first.status, "requesting");
    assert.equal(first.attempts, 1);
    assert.equal(first.lastError, "fiscal authorization pending");
    assert.equal(requestCalls.length, 1);
    assert.equal(requestCalls[0].operationId, "inv-ext");
    const second = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-ext"),
    );
    assert.equal(second.status, "requesting");
    assert.equal(second.attempts, 2);
    assert.deepEqual(
      requestCalls.map((request) => request.operationId),
      ["inv-ext", "inv-ext"],
    );
    const third = await db.unitOfWork.run(a, () =>
      FiscalCommands.processFiscalOperation(context, "inv-ext"),
    );
    assert.equal(third.status, "authorized");
    assert.equal(third.fiscalNumber, 500);
    assert.equal(requestCalls.length, 2);
    assert.equal(
      (await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-ext"))).number,
      500,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.invoices")).rows[0].count,
      1,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.fiscal_operations")).rows[0]
        .count,
      1,
    );
    const messages = await fiscalMessages({ admin, companyId: "company-a" });
    assert.equal(messages.length, 1);
    assert.equal(messages[0].payload.payloadVersion, 1);
  });
});

test("fiscal postgres: list keyset filters by status and document kind", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const { FiscalOperation } = await import("@pazos-dev/billing-core");
    for (const [id, kind, status] of [
      ["d-b", "sale-invoice", "pending"],
      ["d-a", "purchase-invoice", "pending"],
      ["d-c", "sale-invoice", "not-required"],
      ["d-d", "sale-credit-note", "pending"],
    ]) {
      await db.unitOfWork.run(a, () =>
        db.fiscalOperationWriter.insert(
          new FiscalOperation({
            operationId: id,
            documentId: id,
            documentKind: kind,
            status,
          }),
        ),
      );
    }
    const first = await db.unitOfWork.run(a, () =>
      FiscalQueries.listFiscalOperations(db.fiscalOperationReader, { limit: 2 }),
    );
    assert.deepEqual(
      first.items.map((item) => item.operationId),
      ["d-a", "d-b"],
    );
    assert.equal(first.nextCursor, "d-b");
    const second = await db.unitOfWork.run(a, () =>
      FiscalQueries.listFiscalOperations(db.fiscalOperationReader, {
        limit: 2,
        after: first.nextCursor,
      }),
    );
    assert.deepEqual(
      second.items.map((item) => item.operationId),
      ["d-c", "d-d"],
    );
    assert.equal(second.nextCursor, null);
    const filtered = await db.unitOfWork.run(a, () =>
      FiscalQueries.listFiscalOperations(db.fiscalOperationReader, {
        limit: 10,
        status: "pending",
        documentKind: "sale-invoice",
      }),
    );
    assert.deepEqual(
      filtered.items.map((item) => item.operationId),
      ["d-b"],
    );
  });
});
