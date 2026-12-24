import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");

test("fiscal RLS: isolates settings and operations, denies empty scope and cross-tenant writes", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const b = scope("company-b");

    await db.unitOfWork.run(a, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-invoice",
        fiscalRequired: true,
      }),
    );
    await db.unitOfWork.run(b, () =>
      FiscalCommands.setFiscalSetting(db.fiscalSettingWriter, {
        documentKind: "sale-invoice",
        fiscalRequired: false,
      }),
    );
    await registerSeries(db, a, {
      id: "series-ext",
      documentType: "sale-invoice",
      seriesCode: "E",
      numbering: "external",
    });
    await registerSeries(db, b, {
      id: "series-ext",
      documentType: "sale-invoice",
      seriesCode: "E",
      numbering: "external",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-shared",
      saleId: "sale-shared",
      seriesId: "series-ext",
    });
    await issuedSaleInvoice(db, b, {
      invoiceId: "inv-shared",
      saleId: "sale-shared",
      seriesId: "series-ext",
    });

    const statusA = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-shared"),
    );
    const statusB = await db.unitOfWork.run(b, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-shared"),
    );
    assert.equal(statusA.status, "pending");
    assert.equal(statusB.status, "not-required");
    assert.equal(
      (
        await db.unitOfWork.run(a, () =>
          FiscalQueries.getFiscalSetting(db.fiscalSettingReader, "sale-invoice"),
        )
      ).fiscalRequired,
      true,
    );
    assert.equal(
      (
        await db.unitOfWork.run(b, () =>
          FiscalQueries.getFiscalSetting(db.fiscalSettingReader, "sale-invoice"),
        )
      ).fiscalRequired,
      false,
    );

    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-shared",
      ),
    );
    await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalAuthorization(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        db.fiscalDocumentNumbers,
        "inv-shared",
        { authorizationCode: "A-1", authorizedAt: AUTH_AT, number: 700 },
      ),
    );
    const authA = await db.unitOfWork.run(a, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-shared"),
    );
    const authB = await db.unitOfWork.run(b, () =>
      FiscalQueries.getFiscalStatus(db.fiscalOperationReader, "inv-shared"),
    );
    assert.equal(authA.status, "authorized");
    assert.equal(authA.fiscalNumber, 700);
    assert.equal(authB.status, "not-required");
    assert.equal(
      (
        await admin.query(
          "select number from billing.invoices where company_id = 'company-a' and id = 'inv-shared'",
        )
      ).rows[0].number,
      700,
    );
    assert.equal(
      (
        await admin.query(
          "select number from billing.invoices where company_id = 'company-b' and id = 'inv-shared'",
        )
      ).rows[0].number,
      null,
    );
    const listB = await db.unitOfWork.run(b, () =>
      FiscalQueries.listFiscalOperations(db.fiscalOperationReader, { limit: 10 }),
    );
    assert.deepEqual(
      listB.items.map((item) => item.operationId),
      ["inv-shared"],
    );

    const probe = await app.connect();
    try {
      for (const table of ["fiscal_operations", "fiscal_settings"]) {
        const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
        assert.equal(counted.rows[0].count, 0, `${table} without context`);
      }
      await assert.rejects(
        probe.query(
          `insert into billing.fiscal_settings (company_id, document_kind, fiscal_required)
           values ('company-a', 'sale-invoice', true)`,
        ),
        (error) => error.code === "42501",
      );
      await probe.query("begin");
      await probe.query("select set_config('app.company_id', 'company-a', true)");
      await assert.rejects(
        probe.query(
          `insert into billing.fiscal_settings (company_id, document_kind, fiscal_required)
           values ('company-b', 'sale-invoice', true)`,
        ),
        (error) => error.code === "42501",
      );
      await probe.query("rollback");
      await probe.query("begin");
      await probe.query("select set_config('app.company_id', 'company-a', true)");
      assert.equal(
        (await probe.query("select count(*)::int as count from billing.fiscal_operations")).rows[0]
          .count,
        1,
      );
      await probe.query("rollback");
    } finally {
      probe.release();
    }
  });
});
