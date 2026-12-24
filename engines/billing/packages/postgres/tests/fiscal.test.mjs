import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalError, FiscalQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { issueInvoice, registerSeries } from "./support/invoicing.mjs";
import {
  CLOCK,
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { money } from "./support/sales.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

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

test("fiscal postgres: settings, issuance atomicity, outbox, transitions and rejection", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const env = { admin, companyId: "company-a" };
    assert.deepEqual(
      await db.unitOfWork.run(a, () =>
        FiscalQueries.getFiscalSetting(db.fiscalSettingReader, "sale-invoice"),
      ),
      { documentKind: "sale-invoice", fiscalRequired: false },
    );
    await db.unitOfWork.run(a, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-invoice",
        fiscalRequired: true,
      }),
    );
    await db.unitOfWork.run(a, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-credit-note",
        fiscalRequired: true,
      }),
    );
    await registerSeries(db, a, {
      id: "series-int",
      documentType: "sale-invoice",
      seriesCode: "I",
      numbering: "internal",
    });
    const invoice = await issuedSaleInvoice(db, a, {
      invoiceId: "inv-1",
      saleId: "sale-1",
      seriesId: "series-int",
    });
    assert.equal(invoice.status, "issued");
    const status = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-1"),
    );
    assert.equal(status.status, "pending");
    assert.equal(status.attempts, 0);
    const messages = await fiscalMessages(env);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].aggregate_id, "inv-1");
    assert.equal(messages[0].payload.payloadVersion, 1);
    assert.equal(messages[0].payload.operationId, "inv-1");
    assert.equal(messages[0].payload.lines.length, 1);
    assert.equal(messages[0].payload.totals.total.minorUnits, "1089");

    const replayed = await issueInvoice(db, a, "inv-1", {
      idempotencyKey: "issue-key-1",
      clock: CLOCK,
      paymentPlan: { dueDate: "2026-04-01" },
    });
    assert.equal(replayed.id, "inv-1");
    assert.equal((await fiscalMessages(env)).length, 1);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.fiscal_operations")).rows[0]
        .count,
      1,
    );

    const requesting = await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-1",
      ),
    );
    assert.equal(requesting.status, "requesting");
    const authorized = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalAuthorization(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        db.fiscalDocumentNumbers,
        "inv-1",
        {
          authorizationCode: "AUTH-1",
          authorizedAt: AUTH_AT,
          evidence: { provider: "fake", receipt: "r-1" },
        },
      ),
    );
    assert.equal(authorized.status, "authorized");
    assert.equal(authorized.fiscalNumber, 1);
    assert.deepEqual(authorized.evidence, { provider: "fake", receipt: "r-1" });
    const replay = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalAuthorization(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        db.fiscalDocumentNumbers,
        "inv-1",
        {
          authorizationCode: "AUTH-1",
          authorizedAt: AUTH_AT,
          number: 1,
          evidence: { receipt: "r-1", provider: "fake" },
        },
      ),
    );
    assert.equal(replay.status, "authorized");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            db.fiscalDocumentNumbers,
            "inv-1",
            {
              authorizationCode: "AUTH-2",
              authorizedAt: AUTH_AT,
            },
          ),
        ),
      (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
    );

    await registerNoteSeries(db, a, { id: "credit-series", documentType: "sale-credit-note" });
    const note = await issueCreditNote(
      db,
      a,
      noteInput({
        id: "cn-1",
        invoiceId: "inv-1",
        seriesId: "credit-series",
        amount: money("5.00"),
        idempotencyKey: "cn-key-1",
      }),
    );
    assert.equal(note.status, "issued");
    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "cn-1",
      ),
    );
    const rejected = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalRejection(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "cn-1",
        { reason: "invalid recipient", code: "E02", evidence: { provider: "fake" } },
      ),
    );
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.rejectionCode, "E02");
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.notes where id = 'cn-1'"))
        .rows[0].count,
      1,
    );
    const rejectedReplay = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalRejection(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "cn-1",
        { reason: "invalid recipient", code: "E02", evidence: { provider: "fake" } },
      ),
    );
    assert.equal(rejectedReplay.status, "rejected");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalRejection(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            "cn-1",
            { reason: "another" },
          ),
        ),
      (error) => error instanceof FiscalError && error.name === "FiscalResultConflictError",
    );
    await assert.rejects(
      () =>
        admin.query(
          `update billing.fiscal_operations set last_error = 'tampered'
            where company_id = 'company-a' and operation_id = 'cn-1'`,
        ),
      (error) => error.code === "23514",
    );
  });
});
