import { randomBytes } from "node:crypto";

import { Pool } from "pg";

import { runBillingMigrations } from "../../dist/index.js";

const testUrl = process.env.BILLING_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error(
    "BILLING_TEST_DATABASE_URL must point to a disposable test database; run the suite with " +
      "`pnpm test` (it bootstraps a throwaway cluster when the variable is unset)",
  );
}
if (!/^\/billing_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error(
    "tests only run against the temporary billing_test_* database created by `pnpm test`; " +
      "do not point BILLING_TEST_DATABASE_URL at a shared or production database",
  );
}

export const adminUrl = testUrl;
// Rol unico por base temporal: nunca toca un rol fijo del cluster compartido. El nombre sale del
// sufijo aleatorio de la base y el password es efimero para esta corrida.
export const appRole = `billing_app_${new URL(testUrl).pathname.slice("/billing_test_".length)}`;
const appPassword = randomBytes(16).toString("hex");

const APPLICATION_TABLES = [
  "billing.idempotency_keys",
  "billing.outbox_message",
  "billing.outbox_delivery",
  "billing.inbox_message",
  "billing.tax_definitions",
  "billing.rounding_policies",
  "billing.quotes",
  "billing.quote_lines",
  "billing.quote_revisions",
  "billing.sales",
  "billing.sale_lines",
  "billing.purchases",
  "billing.purchase_lines",
  "billing.document_series",
  "billing.invoices",
  "billing.invoice_lines",
  "billing.invoice_line_sources",
  "billing.source_line_usage",
  "billing.payment_obligations",
  "billing.deliveries",
  "billing.delivery_lines",
  "billing.sale_line_delivery_totals",
  "billing.goods_receipts",
  "billing.goods_receipt_lines",
  "billing.purchase_line_receipt_totals",
  "billing.returns",
  "billing.return_lines",
  "billing.sale_line_return_totals",
  "billing.purchase_line_return_totals",
  "billing.notes",
  "billing.note_lines",
  "billing.invoice_line_credit_totals",
  "billing.accounting_mapping",
  "billing.accounting_mapping_accounts",
  "billing.posting_jobs",
  "billing.posting_job_lines",
  "billing.fiscal_settings",
  "billing.fiscal_operations",
];

export function poolFor(url, options = {}) {
  return new Pool({ connectionString: url, ...options });
}

export function appUrl(role = appRole, password = appPassword) {
  const url = new URL(adminUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

/** Deja el schema `billing` desde cero con las migraciones del paquete y prepara el rol de aplicacion. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists billing cascade");
  await runBillingMigrations(admin, { appliedBy: "billing-test" });
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [appRole]);
  if (existing.rowCount === 0) {
    await admin.query(
      `create role ${appRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
    );
  } else {
    await admin.query(`alter role ${appRole} with login password '${appPassword}'`);
  }
  await admin.query(`grant usage on schema billing to ${appRole}`);
  await admin.query(
    `grant select, insert, update, delete on table ${APPLICATION_TABLES.join(", ")} to ${appRole}`,
  );
}

export async function withDatabase(work, options = {}) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), options.appOptions ?? {});
  try {
    await prepareSchema(admin);
    await work({ admin, app });
  } finally {
    await app.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}
