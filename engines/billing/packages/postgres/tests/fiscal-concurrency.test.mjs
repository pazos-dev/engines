import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

test("fiscal concurrency: repeated authorization completes the external number once and replays", async () => {
  await withDatabase(
    async ({ admin, app }) => {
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
      await db.unitOfWork.run(a, () =>
        FiscalCommands.markFiscalRequesting(
          db.fiscalOperationReader,
          db.fiscalOperationWriter,
          "inv-ext",
        ),
      );
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          db.unitOfWork.run(a, () =>
            FiscalCommands.recordFiscalAuthorization(
              db.fiscalOperationReader,
              db.fiscalOperationWriter,
              db.fiscalDocumentNumbers,
              "inv-ext",
              { authorizationCode: "F-1", authorizedAt: AUTH_AT, number: 300 },
            ),
          ),
        ),
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length + rejected.length, 4);
      for (const entry of fulfilled) {
        assert.equal(entry.value.status, "authorized");
        assert.equal(entry.value.fiscalNumber, 300);
      }
      for (const failure of rejected) {
        assert.equal(failure.reason.name, "FiscalResultConflictError");
      }
      assert.ok(fulfilled.length >= 1);
      assert.equal(
        (
          await admin.query(
            "select number from billing.invoices where company_id = 'company-a' and id = 'inv-ext'",
          )
        ).rows[0].number,
        300,
      );
      assert.equal(
        (
          await admin.query(
            "select status, fiscal_number, attempts from billing.fiscal_operations where company_id = 'company-a' and operation_id = 'inv-ext'",
          )
        ).rows[0].status,
        "authorized",
      );
    },
    { appOptions: { max: 8 } },
  );
});

test("fiscal concurrency: competing external documents cannot claim the same fiscal number", async () => {
  await withDatabase(
    async ({ admin, app }) => {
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
        invoiceId: "inv-ext-a",
        saleId: "sale-a",
        seriesId: "series-ext",
        issueKey: "issue-ext-a",
      });
      await issuedSaleInvoice(db, a, {
        invoiceId: "inv-ext-b",
        saleId: "sale-b",
        seriesId: "series-ext",
        issueKey: "issue-ext-b",
      });
      for (const id of ["inv-ext-a", "inv-ext-b"]) {
        await db.unitOfWork.run(a, () =>
          FiscalCommands.markFiscalRequesting(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            id,
          ),
        );
      }
      const results = await Promise.allSettled(
        ["inv-ext-a", "inv-ext-b"].map((documentId) =>
          db.unitOfWork.run(a, () =>
            FiscalCommands.recordFiscalAuthorization(
              db.fiscalOperationReader,
              db.fiscalOperationWriter,
              db.fiscalDocumentNumbers,
              documentId,
              { authorizationCode: "F-1", authorizedAt: AUTH_AT, number: 400 },
            ),
          ),
        ),
      );
      const fulfilled = results.filter((entry) => entry.status === "fulfilled");
      const rejected = results.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.name, "FiscalDuplicateNumberError");
      const winningId = fulfilled[0].value.documentId;
      const losingId = winningId === "inv-ext-a" ? "inv-ext-b" : "inv-ext-a";
      const rows = await admin.query(
        `select id, number from billing.invoices
          where company_id = 'company-a' order by id`,
      );
      assert.equal(rows.rows.find((row) => row.id === winningId).number, 400);
      assert.equal(rows.rows.find((row) => row.id === losingId).number, null);
      const ops = await admin.query(
        `select operation_id, status from billing.fiscal_operations
          where company_id = 'company-a' order by operation_id`,
      );
      assert.equal(ops.rows.find((row) => row.operation_id === winningId).status, "authorized");
      assert.equal(ops.rows.find((row) => row.operation_id === losingId).status, "requesting");
    },
    { appOptions: { max: 8 } },
  );
});
