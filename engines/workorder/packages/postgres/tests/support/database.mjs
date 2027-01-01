import { randomBytes } from "node:crypto";

import { Pool } from "pg";

import { runWorkOrderMigrations } from "../../dist/index.js";

// Nunca DATABASE_URL: solo la base temporal que crea `pnpm test`.
const testUrl = process.env.WORKORDER_TEST_DATABASE_URL;
if (typeof testUrl !== "string" || testUrl.length === 0) {
  throw new Error("run the suite with `pnpm test`: it creates the disposable test database");
}
if (!/^\/workorder_test_[0-9a-f]{16}$/.test(new URL(testUrl).pathname)) {
  throw new Error("tests only run against the temporary workorder_test_* database");
}

export const adminUrl = testUrl;
export const appRole = `workorder_app_${new URL(testUrl).pathname.slice("/workorder_test_".length)}`;
const appPassword = randomBytes(16).toString("hex");
export const coordinatorRole = appRole.replace("_app_", "_coordinator_");

export const APPEND_ONLY_TABLES = [
  "workorder.notes",
  "workorder.note_versions",
  "workorder.history",
  "workorder.authorizations",
  "workorder.executions",
  "workorder.material_facts",
  "workorder.work_template_versions",
  "workorder.time_corrections",
  "workorder.preventive_plan_versions",
  "workorder.preventive_readings",
  "workorder.preventive_occurrences",
  "workorder.order_reentries",
];
export const MUTABLE_TABLES = [
  "workorder.intakes",
  "workorder.orders",
  "workorder.order_items",
  "workorder.order_lines",
  "workorder.order_outputs",
  "workorder.order_closures",
  "workorder.order_handovers",
  "workorder.order_deadline_changes",
  "workorder.order_counters",
  "workorder.idempotency_keys",
  "workorder.outbox_message",
  "workorder.outbox_delivery",
  "workorder.device_access",
  "workorder.work_templates",
  "workorder.template_counters",
  "workorder.time_entries",
  "workorder.time_counters",
  "workorder.appointments",
  "workorder.appointment_counters",
  "workorder.preventive_plans",
  "workorder.preventive_counters",
];
export const BUSINESS_TABLES = [...MUTABLE_TABLES, ...APPEND_ONLY_TABLES];

export function poolFor(url, options = {}) {
  return new Pool({ connectionString: url, ...options });
}

export function appUrl() {
  const url = new URL(adminUrl);
  url.username = appRole;
  url.password = appPassword;
  return url.toString();
}

/** Login miembro de `erp_outbox_coordinator`, el rol que crean las migraciones. */
export function coordinatorUrl() {
  const url = new URL(appUrl());
  url.username = coordinatorRole;
  return url.toString();
}

/** Schema desde cero con las migraciones del paquete y el rol de aplicacion sin privilegios. */
export async function prepareSchema(admin) {
  await admin.query("drop schema if exists workorder cascade");
  await runWorkOrderMigrations(admin, { appliedBy: "workorder-test" });
  const existing = await admin.query("select 1 from pg_roles where rolname = $1", [appRole]);
  const verb = existing.rowCount === 0 ? "create" : "alter";
  await admin.query(
    `${verb} role ${appRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
  );
  await admin.query(`grant usage on schema workorder to ${appRole}`);
  await admin.query(
    `grant select, insert, update, delete on table ${MUTABLE_TABLES.join(", ")} to ${appRole}`,
  );
  await admin.query(`grant select, insert on table ${APPEND_ONLY_TABLES.join(", ")} to ${appRole}`);
  const member = await admin.query("select 1 from pg_roles where rolname = $1", [coordinatorRole]);
  await admin.query(
    `${member.rowCount === 0 ? "create" : "alter"} role ${coordinatorRole} login password '${appPassword}' nosuperuser nocreatedb nocreaterole nobypassrls`,
  );
  await admin.query(`grant erp_outbox_coordinator to ${coordinatorRole}`);
}

export async function withDatabase(work, appOptions = {}) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl(), appOptions);
  try {
    await prepareSchema(admin);
    await work({ admin, app });
  } finally {
    await app.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}
