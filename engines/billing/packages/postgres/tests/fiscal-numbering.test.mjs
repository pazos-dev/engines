import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalError, FiscalQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

test("fiscal postgres: external numbering completes once, duplicate conflicts and internal mismatch", async () => {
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
      invoiceId: "inv-ext-1",
      saleId: "sale-1",
      seriesId: "series-ext",
      issueKey: "issue-ext-1",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-ext-2",
      saleId: "sale-2",
      seriesId: "series-ext",
      issueKey: "issue-ext-2",
    });
    assert.equal(
      (await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-ext-1"))).number,
      null,
    );
    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-ext-1",
      ),
    );
    const authorized = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalAuthorization(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        db.fiscalDocumentNumbers,
        "inv-ext-1",
        { authorizationCode: "F-1", authorizedAt: AUTH_AT, number: 101 },
      ),
    );
    assert.equal(authorized.fiscalNumber, 101);
    assert.equal(
      (await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-ext-1"))).number,
      101,
    );
    await assert.rejects(
      () =>
        admin.query(
          `update billing.invoices set number = 102, updated_at = now()
            where company_id = 'company-a' and id = 'inv-ext-1'`,
        ),
      (error) => error.code === "23514",
    );
    await assert.rejects(
      () =>
        admin.query(
          `update billing.invoices set issued_at = issued_at where company_id = 'company-a' and id = 'inv-ext-1'`,
        ),
      (error) => error.code === "23514",
    );

    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-ext-2",
      ),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            db.fiscalDocumentNumbers,
            "inv-ext-2",
            { authorizationCode: "F-2", authorizedAt: AUTH_AT, number: 101 },
          ),
        ),
      (error) => error instanceof FiscalError && error.name === "FiscalDuplicateNumberError",
    );
    assert.equal(
      (await db.unitOfWork.run(a, () => db.invoiceReader.findById("inv-ext-2"))).number,
      null,
    );
    const stillRequesting = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-ext-2"),
    );
    assert.equal(stillRequesting.status, "requesting");
    assert.equal(stillRequesting.fiscalNumber, null);

    await registerSeries(db, a, {
      id: "series-int",
      documentType: "sale-invoice",
      seriesCode: "I",
      numbering: "internal",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-int-1",
      saleId: "sale-3",
      seriesId: "series-int",
      issueKey: "issue-int-1",
    });
    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-int-1",
      ),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            db.fiscalDocumentNumbers,
            "inv-int-1",
            { authorizationCode: "F-3", authorizedAt: AUTH_AT, number: 99 },
          ),
        ),
      (error) => error instanceof FiscalError && error.name === "FiscalNumberConflictError",
    );
    const mismatch = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-int-1"),
    );
    assert.equal(mismatch.status, "requesting");
  });
});

test("fiscal postgres: rollback during issuance leaves no operation or fiscal outbox", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-invoice",
        fiscalRequired: true,
      }),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, async () => {
          await issuedSaleInvoice(db, a, { invoiceId: "inv-rb", saleId: "sale-1" });
          throw new Error("rollback after issuance");
        }),
      /rollback after issuance/,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.fiscal_operations")).rows[0]
        .count,
      0,
    );
    assert.equal(
      (
        await admin.query(
          "select count(*)::int as count from billing.outbox_message where topic = 'billing.fiscal-authorization-requested'",
        )
      ).rows[0].count,
      0,
    );
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.invoices")).rows[0].count,
      0,
    );
  });
});
