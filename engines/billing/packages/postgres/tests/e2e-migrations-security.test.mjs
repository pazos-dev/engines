// Contrato e2e de migraciones y seguridad: cadena completa desde cero hasta 0012 con down/up, y
// evidencia/outbox sin secretos. El adaptador fiscal externo real (DGI/CFE) queda fuera de Billing.
import test from "node:test";
import assert from "node:assert/strict";

import { FiscalCommands, FiscalError } from "@pazos-dev/billing-core";

import {
  loadBillingMigrations,
  rollbackLastBillingMigration,
  runBillingMigrations,
} from "../dist/index.js";
import { databaseFor, scope } from "./support/configuration.mjs";
import { adminUrl, poolFor, withDatabase } from "./support/database.mjs";
import { outboxMessages, setFiscalRequired } from "./support/e2e.mjs";
import { registerSeries } from "./support/invoicing.mjs";
import { issuedSaleInvoice } from "./support/notes.mjs";

const VERSIONS = [
  "0001",
  "0002",
  "0003",
  "0004",
  "0005",
  "0006",
  "0007",
  "0008",
  "0009",
  "0010",
  "0011",
  "0012",
];
const AUTH_AT = new Date("2026-03-16T10:00:00.000Z");
const SECRET_KEY =
  /(password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|certificate|^cert$)/i;

function secretKeysIn(value, path = "") {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => secretKeysIn(entry, `${path}[${String(index)}]`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      SECRET_KEY.test(key) ? [`${path}.${key}`] : secretKeysIn(entry, `${path}.${key}`),
    );
  }
  return [];
}

test("e2e migrations: full chain from zero to 0012 applies, rolls back and reapplies", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists billing cascade");
    const first = await runBillingMigrations(admin, { appliedBy: "e2e-migration" });
    assert.deepEqual(first.applied, VERSIONS);
    assert.deepEqual(
      loadBillingMigrations().map((file) => file.version),
      VERSIONS,
    );

    const businessTables = await admin.query(
      `select table_name from information_schema.tables
        where table_schema = 'billing' and table_name <> 'schema_migrations'
        order by table_name`,
    );
    assert.ok(businessTables.rows.length >= 35);
    const names = businessTables.rows.map((row) => row.table_name);
    const companyColumns = await admin.query(
      `select table_name, is_nullable from information_schema.columns
        where table_schema = 'billing' and column_name = 'company_id'
          and table_name = any($1::text[])`,
      [names],
    );
    assert.equal(companyColumns.rows.length, names.length);
    for (const row of companyColumns.rows) {
      assert.equal(row.is_nullable, "NO", `${row.table_name}.company_id NOT NULL`);
    }
    const rls = await admin.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'billing' and c.relkind = 'r' and c.relname <> 'schema_migrations'
        order by c.relname`,
    );
    assert.equal(rls.rows.length, names.length);
    for (const row of rls.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} RLS forced`);
    }
    const policies = await admin.query(
      `select tablename, count(*)::int as count from pg_policies
        where schemaname = 'billing' and policyname = 'tenant_isolation'
        group by tablename`,
    );
    assert.equal(policies.rows.length, names.length);

    for (const version of VERSIONS.toReversed()) {
      assert.equal(await rollbackLastBillingMigration(admin), version);
    }
    assert.equal(await rollbackLastBillingMigration(admin), null);
    assert.equal(
      (await admin.query("select count(*)::int as count from billing.schema_migrations")).rows[0]
        .count,
      0,
    );
    const remaining = await admin.query(
      "select table_name from information_schema.tables where table_schema = 'billing' order by table_name",
    );
    assert.deepEqual(
      remaining.rows.map((row) => row.table_name),
      ["schema_migrations"],
    );

    const second = await runBillingMigrations(admin, { appliedBy: "e2e-migration" });
    assert.deepEqual(second.applied, VERSIONS);
    assert.equal(
      (
        await admin.query(
          "select to_regclass('billing.invoices') as invoices, to_regclass('billing.fiscal_operations') as fiscal",
        )
      ).rows[0].fiscal,
      "billing.fiscal_operations",
    );
  } finally {
    await admin.end();
  }
});

test("e2e security: secret-like fiscal evidence is rejected and outbox/evidence store no secrets", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await setFiscalRequired(db, a, "sale-invoice", true);
    await registerSeries(db, a, {
      id: "series-safe",
      documentType: "sale-invoice",
      seriesCode: "S",
      numbering: "internal",
    });
    await issuedSaleInvoice(db, a, {
      invoiceId: "inv-safe",
      saleId: "sale-safe",
      seriesId: "series-safe",
    });
    await db.unitOfWork.run(a, () =>
      FiscalCommands.markFiscalRequesting(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        "inv-safe",
      ),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FiscalCommands.recordFiscalAuthorization(
            db.fiscalOperationReader,
            db.fiscalOperationWriter,
            db.fiscalDocumentNumbers,
            "inv-safe",
            {
              authorizationCode: "AUTH-X",
              authorizedAt: AUTH_AT,
              evidence: { provider: "fake", apiKey: "should-not-persist" },
            },
          ),
        ),
      (error) => error instanceof FiscalError && error.name === "InvalidFiscalEvidenceError",
    );
    const safeEvidence = { provider: "fake", receiptCode: "R-1", checksum: "abc123" };
    const authorized = await db.unitOfWork.run(a, () =>
      FiscalCommands.recordFiscalAuthorization(
        db.fiscalOperationReader,
        db.fiscalOperationWriter,
        db.fiscalDocumentNumbers,
        "inv-safe",
        {
          authorizationCode: "AUTH-1",
          authorizedAt: AUTH_AT,
          evidence: safeEvidence,
        },
      ),
    );
    assert.equal(authorized.status, "authorized");
    assert.deepEqual(authorized.evidence, safeEvidence);

    const fiscal = await admin.query(
      `select evidence from billing.fiscal_operations
        where company_id = 'company-a' and operation_id = 'inv-safe'`,
    );
    assert.deepEqual(fiscal.rows[0].evidence, safeEvidence);
    const messages = await outboxMessages(admin, "company-a");
    assert.ok(messages.length >= 3);
    assert.deepEqual(secretKeysIn(fiscal.rows[0].evidence), []);
    for (const message of messages) {
      assert.deepEqual(secretKeysIn(message.payload), [], `${message.id} has no secret keys`);
    }
    const raw = JSON.stringify({
      evidence: fiscal.rows[0].evidence,
      payloads: messages.map((message) => message.payload),
    });
    assert.equal(raw.includes("should-not-persist"), false);
    assert.equal(raw.includes("apiKey"), false);
    const stillRequesting = await admin.query(
      `select status from billing.fiscal_operations
        where company_id = 'company-a' and operation_id = 'inv-safe'`,
    );
    assert.equal(stillRequesting.rows[0].status, "authorized");
  });
});
