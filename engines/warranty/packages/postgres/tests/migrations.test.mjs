import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  WarrantyPostgresError,
  loadWarrantyMigrations,
  rollbackLastWarrantyMigration,
  runWarrantyMigrations,
} from "../dist/index.js";
import { adminUrl, poolFor } from "./support/database.mjs";

const BUSINESS_TABLES = [
  "policies",
  "policy_assignments",
  "policy_snapshots",
  "grants",
  "grant_evidence",
  "claims",
  "claim_transitions",
  "claim_evidence",
  "claim_resolutions",
  "claim_resolution_revisions",
  "claim_resolution_lines",
  "claim_executions",
  "claim_coverage_transfers",
  "grant_coverage_reservations",
  "grant_activations",
  "grant_date_corrections",
  "grant_cancellations",
  "idempotency_keys",
  "inbox_message",
  "grant_invoice_slices",
  "outbox_message",
  "outbox_delivery",
];

test("migrations: builds the warranty schema from zero and is idempotent", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");

    assert.deepEqual(
      (await runWarrantyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [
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
        "0013",
        "0014",
        "0015",
        "0016",
        "0017",
      ],
    );
    assert.deepEqual(
      (await runWarrantyMigrations(admin, { appliedBy: "migration-test" })).applied,
      [],
    );

    const ledger = await admin.query(
      "select version, name, checksum, applied_by from warranty.schema_migrations order by version",
    );
    assert.equal(ledger.rows.length, 17);
    assert.equal(ledger.rows[0].version, "0001");
    assert.equal(ledger.rows[0].name, "init");
    assert.match(ledger.rows[0].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[0].applied_by, "migration-test");
    assert.equal(ledger.rows[1].version, "0002");
    assert.equal(ledger.rows[1].name, "grants");
    assert.match(ledger.rows[1].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[1].applied_by, "migration-test");
    assert.equal(ledger.rows[2].version, "0003");
    assert.equal(ledger.rows[2].name, "grants_hardening");
    assert.match(ledger.rows[2].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[2].applied_by, "migration-test");
    assert.equal(ledger.rows[3].version, "0004");
    assert.equal(ledger.rows[3].name, "grant_registration_fingerprint");
    assert.match(ledger.rows[3].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[3].applied_by, "migration-test");
    assert.equal(ledger.rows[4].version, "0005");
    assert.equal(ledger.rows[4].name, "grant_lifecycle");
    assert.match(ledger.rows[4].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[4].applied_by, "migration-test");
    assert.equal(ledger.rows[5].version, "0006");
    assert.equal(ledger.rows[5].name, "grant_activation_completions");
    assert.match(ledger.rows[5].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[5].applied_by, "migration-test");
    assert.equal(ledger.rows[6].version, "0007");
    assert.equal(ledger.rows[6].name, "warranty_inbox");
    assert.match(ledger.rows[6].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[6].applied_by, "migration-test");
    assert.equal(ledger.rows[7].version, "0008");
    assert.equal(ledger.rows[7].name, "grant_invoice_slices");
    assert.match(ledger.rows[7].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[7].applied_by, "migration-test");
    assert.equal(ledger.rows[8].version, "0009");
    assert.equal(ledger.rows[8].name, "warranty_outbox");
    assert.match(ledger.rows[8].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[8].applied_by, "migration-test");
    assert.equal(ledger.rows[9].version, "0010");
    assert.equal(ledger.rows[9].name, "warranty_claims");
    assert.match(ledger.rows[9].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[9].applied_by, "migration-test");
    assert.equal(ledger.rows[10].version, "0011");
    assert.equal(ledger.rows[10].name, "claim_resolutions");
    assert.match(ledger.rows[10].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[10].applied_by, "migration-test");
    assert.equal(ledger.rows[11].version, "0012");
    assert.equal(ledger.rows[11].name, "claim_executions");
    assert.match(ledger.rows[11].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[11].applied_by, "migration-test");
    assert.equal(ledger.rows[12].version, "0013");
    assert.equal(ledger.rows[12].name, "claim_reservation_baseline");
    assert.match(ledger.rows[12].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[12].applied_by, "migration-test");
    assert.equal(ledger.rows[13].version, "0014");
    assert.equal(ledger.rows[13].name, "replacement_coverage");
    assert.match(ledger.rows[13].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[13].applied_by, "migration-test");
    assert.equal(ledger.rows[14].version, "0015");
    assert.equal(ledger.rows[14].name, "replacement_effective_coverage");
    assert.match(ledger.rows[14].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[14].applied_by, "migration-test");
    assert.equal(ledger.rows[15].version, "0016");
    assert.equal(ledger.rows[15].name, "claim_execution_identity");
    assert.match(ledger.rows[15].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[15].applied_by, "migration-test");
    assert.equal(ledger.rows[16].version, "0017");
    assert.equal(ledger.rows[16].name, "read_model_cursor_indexes");
    assert.match(ledger.rows[16].checksum, /^[0-9a-f]{64}$/);
    assert.equal(ledger.rows[16].applied_by, "migration-test");

    const tables = await admin.query(
      `select table_name from information_schema.tables
       where table_schema = 'warranty' order by table_name`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.table_name).toSorted(),
      [...BUSINESS_TABLES, "schema_migrations"].toSorted(),
    );

    for (const table of BUSINESS_TABLES) {
      const rls = await admin.query(
        `select c.relrowsecurity, c.relforcerowsecurity
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'warranty' and c.relname = $1`,
        [table],
      );
      assert.equal(rls.rows[0].relrowsecurity, true, `${table} RLS enabled`);
      assert.equal(rls.rows[0].relforcerowsecurity, true, `${table} RLS forced`);

      const policy = await admin.query(
        `select qual, with_check from pg_policies
          where schemaname = 'warranty' and tablename = $1 and policyname = 'tenant_isolation'`,
        [table],
      );
      assert.equal(policy.rows.length, 1, `${table} tenant_isolation policy`);
      assert.match(policy.rows[0].qual, /current_setting/);
      assert.match(policy.rows[0].qual, /app\.company_id/);
      assert.match(policy.rows[0].with_check, /current_setting/);
      assert.match(policy.rows[0].with_check, /app\.company_id/);

      const columns = await admin.query(
        `select column_name, is_nullable from information_schema.columns
          where table_schema = 'warranty' and table_name = $1 and column_name = 'company_id'`,
        [table],
      );
      assert.equal(columns.rows[0]?.is_nullable, "NO", `${table} company_id not null`);
    }

    const lineCountColumn = await admin.query(
      `select is_nullable, data_type from information_schema.columns
        where table_schema = 'warranty' and table_name = 'claim_resolution_revisions'
          and column_name = 'line_count'`,
    );
    assert.deepEqual(lineCountColumn.rows[0], { is_nullable: "NO", data_type: "integer" });

    const baselineColumn = await admin.query(
      `select is_nullable, data_type, column_default from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(baselineColumn.rows[0]?.is_nullable, "NO");
    assert.equal(baselineColumn.rows[0]?.data_type, "text");
    assert.match(baselineColumn.rows[0]?.column_default ?? "", /0/);

    const provenanceColumn = await admin.query(
      `select is_nullable, data_type from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grants'
          and column_name = 'replacement_provenance'`,
    );
    assert.deepEqual(provenanceColumn.rows[0], { is_nullable: "YES", data_type: "jsonb" });

    for (const table of ["outbox_message", "outbox_delivery"]) {
      const coordinatorPolicy = await admin.query(
        `select roles, qual, with_check from pg_policies
          where schemaname = 'warranty' and tablename = $1 and policyname = 'outbox_coordinator'`,
        [table],
      );
      assert.equal(coordinatorPolicy.rows.length, 1, `${table} outbox_coordinator policy`);
      assert.match(String(coordinatorPolicy.rows[0].roles), /erp_outbox_coordinator/);
      assert.equal(coordinatorPolicy.rows[0].qual, "true");
      assert.equal(coordinatorPolicy.rows[0].with_check, "true");
    }

    const coordinatorRole = await admin.query(
      `select rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
         from pg_roles where rolname = 'erp_outbox_coordinator'`,
    );
    assert.equal(coordinatorRole.rows.length, 1);
    assert.deepEqual(coordinatorRole.rows[0], {
      rolcanlogin: false,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
    });
    const coordinatorGrants = await admin.query(
      `select has_schema_privilege('erp_outbox_coordinator', 'warranty', 'USAGE') as usage,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_message', 'SELECT') as message_select,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_message', 'INSERT') as message_insert,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_message', 'UPDATE') as message_update,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_message', 'DELETE') as message_delete,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_delivery', 'SELECT') as delivery_select,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_delivery', 'INSERT') as delivery_insert,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_delivery', 'UPDATE') as delivery_update,
              has_table_privilege('erp_outbox_coordinator', 'warranty.outbox_delivery', 'DELETE') as delivery_delete`,
    );
    assert.deepEqual(coordinatorGrants.rows[0], {
      usage: true,
      message_select: true,
      message_insert: true,
      message_update: true,
      message_delete: false,
      delivery_select: true,
      delivery_insert: true,
      delivery_update: true,
      delivery_delete: false,
    });

    const constraints = await admin.query(
      `select conrelid::regclass::text as table_name, conname, contype,
              pg_get_constraintdef(oid) as definition
         from pg_constraint
        where connamespace = 'warranty'::regnamespace
        order by conname`,
    );
    const byName = new Map(constraints.rows.map((row) => [row.conname, row]));
    assert.match(byName.get("policies_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(byName.get("policy_assignments_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("policy_snapshots_pkey")?.definition ?? "",
      /\(company_id, policy_id, policy_version, tracking\)/,
    );
    assert.match(
      byName.get("policy_assignments_logical_key")?.definition ?? "",
      /UNIQUE NULLS NOT DISTINCT \(company_id, policy_id, sellable_id, counterparty_id\)/,
    );
    assert.match(
      byName.get("policy_assignments_policy_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, policy_id\) REFERENCES warranty\.policies\(company_id, id\)/,
    );
    assert.match(
      byName.get("policy_snapshots_policy_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, policy_id\) REFERENCES warranty\.policies\(company_id, id\)/,
    );
    assert.match(byName.get("grants_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("grant_evidence_pkey")?.definition ?? "",
      /\(company_id, grant_id, document_id\)/,
    );
    assert.match(
      byName.get("grant_evidence_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("idempotency_keys_pkey")?.definition ?? "",
      /\(company_id, scope, operation, key\)/,
    );
    assert.match(byName.get("grant_activations_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.equal(byName.get("grant_activations_grant_key"), undefined);
    assert.equal(byName.get("grant_activations_fact_key"), undefined);
    assert.match(
      byName.get("grant_activations_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(byName.get("grant_date_corrections_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("grant_date_corrections_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(byName.get("grant_cancellations_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("inbox_message_pkey")?.definition ?? "",
      /\(company_id, producer, consumer, message_id\)/,
    );
    assert.match(
      byName.get("outbox_message_pkey")?.definition ?? "",
      /\(company_id, producer, id\)/,
    );
    assert.ok(
      constraints.rows.some(
        (row) =>
          row.contype === "u" &&
          /UNIQUE \(company_id, topic, idempotency_key\)/.test(row.definition),
      ),
      "outbox_message unique by company, topic and idempotency key",
    );
    assert.match(byName.get("outbox_message_status_check")?.definition ?? "", /status/);
    assert.match(
      byName.get("outbox_message_payload_version_check")?.definition ?? "",
      /payloadVersion/,
    );
    assert.match(
      byName.get("outbox_delivery_pkey")?.definition ?? "",
      /\(company_id, producer, message_id, consumer\)/,
    );
    assert.match(
      byName.get("outbox_delivery_message_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, producer, message_id\) REFERENCES warranty\.outbox_message\(company_id, producer, id\)/,
    );
    assert.match(byName.get("outbox_delivery_status_check")?.definition ?? "", /status/);
    assert.match(
      byName.get("outbox_delivery_attempts_non_negative")?.definition ?? "",
      /attempts >= 0/,
    );
    assert.match(
      byName.get("grant_cancellations_grant_key")?.definition ?? "",
      /UNIQUE \(company_id, grant_id\)/,
    );
    assert.match(byName.get("claims_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.match(
      byName.get("claims_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("claims_related_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, related_claim_id\) REFERENCES warranty\.claims\(company_id, id\)/,
    );
    assert.match(
      byName.get("claims_company_id_id_grant_id_key")?.definition ?? "",
      /UNIQUE \(company_id, id, grant_id\)/,
    );
    assert.match(
      byName.get("claim_transitions_pkey")?.definition ?? "",
      /\(company_id, claim_id, version\)/,
    );
    assert.match(
      byName.get("claim_transitions_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id\) REFERENCES warranty\.claims\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_evidence_pkey")?.definition ?? "",
      /\(company_id, claim_id, document_id\)/,
    );
    assert.match(
      byName.get("claim_evidence_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id\) REFERENCES warranty\.claims\(company_id, id\)/,
    );
    assert.match(byName.get("claims_quantity_check")?.definition ?? "", /quantity ~/);
    assert.match(byName.get("claims_closed_at_check")?.definition ?? "", /closed_at/);
    assert.match(
      byName.get("claims_authorization_check")?.definition ?? "",
      /authorization_reference/,
    );
    assert.match(byName.get("claim_evidence_removal_check")?.definition ?? "", /removal_reason/);
    assert.match(
      byName.get("claim_resolution_revisions_pkey")?.definition ?? "",
      /\(company_id, claim_id, revision\)/,
    );
    assert.match(
      byName.get("claim_resolution_revisions_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id\) REFERENCES warranty\.claims\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_resolution_revisions_line_count_check")?.definition ?? "",
      /line_count >= 1/,
    );
    assert.match(
      byName.get("claim_resolution_lines_pkey")?.definition ?? "",
      /\(company_id, claim_id, revision, line_id\)/,
    );
    assert.match(
      byName.get("claim_resolution_lines_revision_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, revision\) REFERENCES warranty\.claim_resolution_revisions\(company_id, claim_id, revision\)/,
    );
    assert.match(
      byName.get("claim_resolutions_pkey")?.definition ?? "",
      /\(company_id, claim_id\)/,
    );
    assert.match(
      byName.get("claim_resolutions_revision_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, current_revision\) REFERENCES warranty\.claim_resolution_revisions\(company_id, claim_id, revision\)/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_pkey")?.definition ?? "",
      /\(company_id, claim_id, revision, line_id\)/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, grant_id\) REFERENCES warranty\.claims\(company_id, id, grant_id\)/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_line_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, revision, line_id\) REFERENCES warranty\.claim_resolution_lines\(company_id, claim_id, revision, line_id\)/,
    );
    assert.match(
      byName.get("claim_resolution_lines_effect_kind_check")?.definition ?? "",
      /effect/,
    );
    assert.match(
      byName.get("claim_resolution_lines_quantity_check")?.definition ?? "",
      /quantity ~/,
    );
    assert.match(
      byName.get("claim_resolution_lines_required_description_check")?.definition ?? "",
      /description/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_audit_check")?.definition ?? "",
      /released_at/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_release_time_check")?.definition ?? "",
      /released_at/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_release_time_check")?.definition ?? "",
      /released_at >= created_at/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_quantity_check")?.definition ?? "",
      /quantity ~/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_baseline_check")?.definition ?? "",
      /executed_baseline/,
    );
    assert.match(
      byName.get("grant_coverage_reservations_status_check")?.definition ?? "",
      /status/,
    );
    assert.match(byName.get("claim_executions_pkey")?.definition ?? "", /\(company_id, id\)/);
    assert.equal(byName.get("claim_executions_reference_key"), undefined);
    assert.match(
      byName.get("claim_executions_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_executions_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, grant_id\) REFERENCES warranty\.claims\(company_id, id, grant_id\)/,
    );
    assert.match(
      byName.get("claim_executions_line_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, revision, line_id\) REFERENCES warranty\.claim_resolution_lines\(company_id, claim_id, revision, line_id\)/,
    );
    assert.match(byName.get("claim_executions_quantity_check")?.definition ?? "", /quantity ~/);
    assert.match(byName.get("claim_executions_effect_kind_check")?.definition ?? "", /effect/);
    assert.match(
      byName.get("claim_executions_reference_contract_check")?.definition ?? "",
      /reference_source/,
    );

    assert.match(
      byName.get("grants_replacement_provenance_shape_check")?.definition ?? "",
      /replacement_provenance/,
    );
    assert.match(
      byName.get("grants_replacement_provenance_shape_check")?.definition ?? "",
      /effectiveAt/,
    );
    assert.match(byName.get("grants_replacement_origin_check")?.definition ?? "", /origin/);
    assert.match(
      byName.get("claim_coverage_transfers_pkey")?.definition ?? "",
      /\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_successor_key")?.definition ?? "",
      /UNIQUE \(company_id, successor_grant_id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_execution_key")?.definition ?? "",
      /UNIQUE \(company_id, execution_id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_reference_key")?.definition ?? "",
      /UNIQUE \(company_id, reference_source, reference_resource_type, reference_resource_id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, source_grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_successor_grant_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, successor_grant_id\) REFERENCES warranty\.grants\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_claim_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, source_grant_id\) REFERENCES warranty\.claims\(company_id, id, grant_id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_execution_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, execution_id\) REFERENCES warranty\.claim_executions\(company_id, id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_line_fk")?.definition ?? "",
      /FOREIGN KEY \(company_id, claim_id, revision, line_id\) REFERENCES warranty\.claim_resolution_lines\(company_id, claim_id, revision, line_id\)/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_quantity_check")?.definition ?? "",
      /quantity ~/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_continuity_policy_check")?.definition ?? "",
      /continuity_policy/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_period_check")?.definition ?? "",
      /successor_ends_at/,
    );
    assert.match(
      byName.get("claim_coverage_transfers_period_check")?.definition ?? "",
      /greatest\(occurred_at, recorded_at\)/i,
    );
    assert.match(
      byName.get("claim_coverage_transfers_period_check")?.definition ?? "",
      /successor_starts_at = occurred_at/i,
    );
    assert.match(
      byName.get("claim_coverage_transfers_reference_contract_check")?.definition ?? "",
      /replacement-delivery/,
    );

    const sourceIndex = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'warranty' and indexname = 'grants_source_fact_key'`,
    );
    assert.equal(sourceIndex.rows.length, 1);
    assert.match(sourceIndex.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(sourceIndex.rows[0].indexdef, /coalesce/i);

    const triggers = await admin.query(
      `select tgname from pg_trigger
        where tgrelid in (
          'warranty.policies'::regclass,
          'warranty.policy_snapshots'::regclass,
          'warranty.grants'::regclass,
          'warranty.grant_evidence'::regclass,
          'warranty.grant_activations'::regclass,
          'warranty.grant_date_corrections'::regclass,
          'warranty.grant_cancellations'::regclass,
          'warranty.inbox_message'::regclass,
          'warranty.claims'::regclass,
          'warranty.claim_transitions'::regclass,
          'warranty.claim_evidence'::regclass,
          'warranty.claim_resolution_revisions'::regclass,
          'warranty.claim_resolution_lines'::regclass,
          'warranty.claim_resolutions'::regclass,
          'warranty.claim_executions'::regclass,
          'warranty.grant_coverage_reservations'::regclass,
          'warranty.claim_coverage_transfers'::regclass
        )
          and not tgisinternal
        order by tgname`,
    );
    assert.deepEqual(
      triggers.rows.map((row) => row.tgname),
      [
        "claim_coverage_transfers_consistency",
        "claim_coverage_transfers_immutable",
        "claim_evidence_history",
        "claim_executions_immutable",
        "claim_executions_line_contract",
        "claim_resolution_lines_immutable",
        "claim_resolution_lines_limit",
        "claim_resolution_revisions_immutable",
        "claim_resolutions_pointer",
        "claim_transitions_immutable",
        "claims_immutable",
        "grant_activations_immutable",
        "grant_cancellations_immutable",
        "grant_coverage_reservations_guarded",
        "grant_date_corrections_immutable",
        "grant_evidence_history",
        "grants_immutable",
        "grants_replacement_provenance_guard",
        "inbox_message_immutable",
        "policies_version_monotonic",
        "policy_snapshots_immutable",
      ],
    );
    const reservationGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_coverage_reservation_mutation()'::regprocedure) as definition",
    );
    assert.match(reservationGuard.rows[0].definition, /executed_baseline/);
    assert.match(reservationGuard.rows[0].definition, /released_at < old\.created_at/);
    const transferGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_claim_coverage_transfer_consistency()'::regprocedure) as definition",
    );
    assert.match(transferGuard.rows[0].definition, /subject_kind/);
    assert.match(transferGuard.rows[0].definition, /replacementPolicy/);
    assert.match(transferGuard.rows[0].definition, /exceeds source grant coverage/);
    assert.match(transferGuard.rows[0].definition, /successor_starts_at/);
    assert.match(transferGuard.rows[0].definition, /effectiveAt/);
    assert.match(transferGuard.rows[0].definition, /for update/i);

    const lifecycleIndexes = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'warranty'
          and indexname in (
            'grants_starts_at_idx',
            'grants_ends_at_idx',
            'grants_physical_references_idx',
            'grant_activations_recorded_idx',
            'grant_date_corrections_new_ends_idx',
            'grant_cancellations_recorded_idx'
          )
        order by indexname`,
    );
    assert.deepEqual(
      lifecycleIndexes.rows.map((row) => row.indexname),
      [
        "grant_activations_recorded_idx",
        "grant_cancellations_recorded_idx",
        "grant_date_corrections_new_ends_idx",
        "grants_ends_at_idx",
        "grants_physical_references_idx",
        "grants_starts_at_idx",
      ],
    );

    const inboxIndexes = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'warranty'
          and indexname in ('inbox_message_topic_idx', 'inbox_message_received_idx')
        order by indexname`,
    );
    assert.deepEqual(
      inboxIndexes.rows.map((row) => row.indexname),
      ["inbox_message_received_idx", "inbox_message_topic_idx"],
    );

    const outboxIndexes = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'warranty' and indexname = 'outbox_delivery_claim_idx'`,
    );
    assert.deepEqual(
      outboxIndexes.rows.map((row) => row.indexname),
      ["outbox_delivery_claim_idx"],
    );

    const claimIndexes = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'warranty'
          and indexname in (
            'claims_status_opened_idx',
            'claims_grant_opened_idx',
            'claims_counterparty_opened_idx',
            'grant_coverage_reservations_grant_status_idx',
            'grant_coverage_reservations_claim_revision_idx',
            'grant_coverage_reservations_active_line_key',
            'claim_executions_claim_recorded_idx',
            'claim_executions_claim_line_idx',
            'claim_executions_grant_effect_idx'
          )
        order by indexname`,
    );
    assert.deepEqual(
      claimIndexes.rows.map((row) => row.indexname),
      [
        "claim_executions_claim_line_idx",
        "claim_executions_claim_recorded_idx",
        "claim_executions_grant_effect_idx",
        "claims_counterparty_opened_idx",
        "claims_grant_opened_idx",
        "claims_status_opened_idx",
        "grant_coverage_reservations_active_line_key",
        "grant_coverage_reservations_claim_revision_idx",
        "grant_coverage_reservations_grant_status_idx",
      ],
    );
    const transferIndexes = await admin.query(
      `select indexname from pg_indexes
        where schemaname = 'warranty'
          and indexname in (
            'claim_coverage_transfers_source_idx',
            'claim_coverage_transfers_claim_idx'
          )
        order by indexname`,
    );
    assert.deepEqual(
      transferIndexes.rows.map((row) => row.indexname),
      ["claim_coverage_transfers_claim_idx", "claim_coverage_transfers_source_idx"],
    );
    const activeReservationIndex = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'warranty'
          and indexname = 'grant_coverage_reservations_active_line_key'`,
    );
    assert.match(activeReservationIndex.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(activeReservationIndex.rows[0].indexdef, /status/);
    const executionReferenceIndex = await admin.query(
      `select indexdef from pg_indexes
        where schemaname = 'warranty' and indexname = 'claim_executions_reference_idx'`,
    );
    assert.match(
      executionReferenceIndex.rows[0].indexdef,
      /\(company_id, reference_source, reference_resource_type, reference_resource_id\)/,
    );
    assert.doesNotMatch(executionReferenceIndex.rows[0].indexdef, /UNIQUE/);
    const singleUseIndex = await admin.query(
      "select indexdef from pg_indexes where schemaname = 'warranty' and indexname = 'claim_executions_reference_single_use_key'",
    );
    assert.match(singleUseIndex.rows[0].indexdef, /UNIQUE INDEX/);
    assert.match(singleUseIndex.rows[0].indexdef, /WHERE \(kind <> 'repair'/);
    const cursorIndexes = await admin.query(
      `select indexname, indexdef from pg_indexes
        where schemaname = 'warranty'
          and indexname in (
            'grants_recorded_cursor_idx',
            'grants_direction_recorded_cursor_idx',
            'claims_opened_cursor_idx'
          )
        order by indexname`,
    );
    assert.deepEqual(
      cursorIndexes.rows.map((row) => row.indexname),
      [
        "claims_opened_cursor_idx",
        "grants_direction_recorded_cursor_idx",
        "grants_recorded_cursor_idx",
      ],
    );
    assert.match(
      cursorIndexes.rows.find((row) => row.indexname === "grants_recorded_cursor_idx").indexdef,
      /\(company_id, recorded_at, id COLLATE "C"\)/,
    );
    assert.match(
      cursorIndexes.rows.find((row) => row.indexname === "grants_direction_recorded_cursor_idx")
        .indexdef,
      /\(company_id, direction, recorded_at, id COLLATE "C"\)/,
    );
    assert.match(
      cursorIndexes.rows.find((row) => row.indexname === "claims_opened_cursor_idx").indexdef,
      /\(company_id, opened_at, id COLLATE "C"\)/,
    );

    const files = loadWarrantyMigrations();
    assert.deepEqual(
      files.map((file) => [file.version, file.name, file.down !== null]),
      [
        ["0001", "init", true],
        ["0002", "grants", true],
        ["0003", "grants_hardening", true],
        ["0004", "grant_registration_fingerprint", true],
        ["0005", "grant_lifecycle", true],
        ["0006", "grant_activation_completions", true],
        ["0007", "warranty_inbox", true],
        ["0008", "grant_invoice_slices", true],
        ["0009", "warranty_outbox", true],
        ["0010", "warranty_claims", true],
        ["0011", "claim_resolutions", true],
        ["0012", "claim_executions", true],
        ["0013", "claim_reservation_baseline", true],
        ["0014", "replacement_coverage", true],
        ["0015", "replacement_effective_coverage", true],
        ["0016", "claim_execution_identity", true],
        ["0017", "read_model_cursor_indexes", true],
      ],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: down reverts the schema objects safely and up recreates them", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    assert.equal(await rollbackLastWarrantyMigration(admin), null);

    await runWarrantyMigrations(admin);
    const seed = await admin.connect();
    try {
      await seed.query("begin");
      await seed.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await seed.query(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, producer, fact_kind, fact_id)
         values ('company-a', 'kept-grant', 'issued', 'quantity', 'sellable-1', '1',
                 'counterparty-1', '{}'::jsonb, 'manual', 'manual', now(),
                 'host', 'fact', 'seed-1')`,
      );
      await seed.query(
        `insert into warranty.grant_activations
           (company_id, id, grant_id, trigger_kind, starts_at, fact_key, recorded_at)
         values ('company-a', 'act-1', 'kept-grant', 'manual', now(), 'activation-request', now())`,
      );
      await seed.query(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version)
         values ('company-a', 'kept-claim', 'kept-grant', 'counterparty-1', '1', 'semilla',
                 'open', 'actor-seed', now(), 1)`,
      );
      await seed.query("commit");
    } finally {
      seed.release();
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0017");
    for (const indexName of [
      "grants_recorded_cursor_idx",
      "grants_direction_recorded_cursor_idx",
      "claims_opened_cursor_idx",
    ]) {
      const dropped = await admin.query(`select to_regclass('warranty.${indexName}') as name`);
      assert.equal(dropped.rows[0].name, null, `${indexName} dropped by 0017 down`);
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0016");
    const restoredReferenceKey = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'warranty.claim_executions'::regclass
          and conname = 'claim_executions_reference_key'`,
    );
    assert.match(
      restoredReferenceKey.rows[0].definition,
      /UNIQUE \(company_id, reference_source, reference_resource_type, reference_resource_id\)/,
    );
    const droppedExecutionReferenceIndex = await admin.query(
      "select to_regclass('warranty.claim_executions_reference_idx') as name",
    );
    assert.equal(droppedExecutionReferenceIndex.rows[0].name, null);
    const droppedSingleUseIndex = await admin.query(
      "select to_regclass('warranty.claim_executions_reference_single_use_key') as name",
    );
    assert.equal(droppedSingleUseIndex.rows[0].name, null);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0015");
    const restoredShapeCheck = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'warranty.grants'::regclass
          and conname = 'grants_replacement_provenance_shape_check'`,
    );
    assert.doesNotMatch(restoredShapeCheck.rows[0].definition, /effectiveAt/);
    const restoredPeriodCheck = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'warranty.claim_coverage_transfers'::regclass
          and conname = 'claim_coverage_transfers_period_check'`,
    );
    assert.match(restoredPeriodCheck.rows[0].definition, /greatest\(occurred_at, recorded_at\)/i);
    const restoredTransferGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_claim_coverage_transfer_consistency()'::regprocedure) as definition",
    );
    assert.doesNotMatch(restoredTransferGuard.rows[0].definition, /effectiveAt/);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0014");
    const droppedTransfers = await admin.query(
      "select to_regclass('warranty.claim_coverage_transfers') as name",
    );
    assert.equal(
      droppedTransfers.rows[0].name,
      null,
      "claim_coverage_transfers dropped by 0014 down",
    );
    const droppedProvenance = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grants'
          and column_name = 'replacement_provenance'`,
    );
    assert.equal(droppedProvenance.rows.length, 0, "replacement_provenance dropped by 0014 down");
    for (const fn of [
      "warranty.enforce_replacement_grant_provenance()",
      "warranty.enforce_claim_coverage_transfer_consistency()",
      "warranty.reject_claim_coverage_transfer_mutation()",
    ]) {
      const droppedFunction = await admin.query(`select to_regprocedure('${fn}') as name`);
      assert.equal(droppedFunction.rows[0].name, null, `${fn} dropped by 0014 down`);
    }
    const restoredGrantGuardAfterReplacement = await admin.query(
      "select pg_get_functiondef('warranty.reject_grant_mutation()'::regprocedure) as definition",
    );
    assert.doesNotMatch(
      restoredGrantGuardAfterReplacement.rows[0].definition,
      /replacement_provenance/,
    );
    const restoredLineGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_claim_execution_line_snapshot()'::regprocedure) as definition",
    );
    assert.doesNotMatch(restoredLineGuard.rows[0].definition, /replacement/);
    const restoredExecutions = await admin.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = 'warranty.claim_executions'::regclass
          and conname = 'claim_executions_kind_check'`,
    );
    assert.doesNotMatch(restoredExecutions.rows[0].definition, /replacement/);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0013");
    const droppedBaselineColumn = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(droppedBaselineColumn.rows.length, 0, "executed_baseline dropped by 0013 down");
    const droppedBaselineConstraint = await admin.query(
      `select 1 from pg_constraint
        where conrelid = 'warranty.grant_coverage_reservations'::regclass
          and conname = 'grant_coverage_reservations_baseline_check'`,
    );
    assert.equal(droppedBaselineConstraint.rowCount, 0, "baseline check dropped by 0013 down");
    const restoredReservationGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_coverage_reservation_mutation()'::regprocedure) as definition",
    );
    assert.doesNotMatch(restoredReservationGuard.rows[0].definition, /executed_baseline/);
    assert.match(restoredReservationGuard.rows[0].definition, /released_at < old\.created_at/);
    const keptReservationsAfterBaseline = await admin.query(
      "select to_regclass('warranty.grant_coverage_reservations') as name",
    );
    assert.equal(
      keptReservationsAfterBaseline.rows[0].name,
      "warranty.grant_coverage_reservations",
      "reservations kept by 0013 down",
    );
    assert.equal(await rollbackLastWarrantyMigration(admin), "0012");
    const droppedExecutions = await admin.query(
      "select to_regclass('warranty.claim_executions') as name",
    );
    assert.equal(droppedExecutions.rows[0].name, null, "claim_executions dropped by 0012 down");
    const droppedExecutionFunction = await admin.query(
      "select to_regprocedure('warranty.reject_claim_execution_mutation()') as name",
    );
    assert.equal(droppedExecutionFunction.rows[0].name, null, "execution function dropped");
    const droppedExecutionLineFunction = await admin.query(
      "select to_regprocedure('warranty.enforce_claim_execution_line_snapshot()') as name",
    );
    assert.equal(
      droppedExecutionLineFunction.rows[0].name,
      null,
      "execution line contract function dropped",
    );
    const keptClaimAfterExecutions = await admin.query(
      "select to_regclass('warranty.claims') as name",
    );
    assert.equal(
      keptClaimAfterExecutions.rows[0].name,
      "warranty.claims",
      "claims kept by 0012 down",
    );
    const keptReservationsAfterExecutions = await admin.query(
      "select to_regclass('warranty.grant_coverage_reservations') as name",
    );
    assert.equal(
      keptReservationsAfterExecutions.rows[0].name,
      "warranty.grant_coverage_reservations",
      "reservations kept by 0012 down",
    );
    assert.equal(await rollbackLastWarrantyMigration(admin), "0011");
    for (const table of [
      "claim_resolutions",
      "claim_resolution_revisions",
      "claim_resolution_lines",
      "grant_coverage_reservations",
    ]) {
      const dropped = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by 0011 down`);
    }
    const keptClaimsAfterResolutions = await admin.query(
      "select to_regclass('warranty.claims') as name",
    );
    assert.equal(
      keptClaimsAfterResolutions.rows[0].name,
      "warranty.claims",
      "claims kept by 0011 down",
    );
    const droppedGrantIdentity = await admin.query(
      `select 1 from pg_constraint
        where conrelid = 'warranty.claims'::regclass
          and conname = 'claims_company_id_id_grant_id_key'`,
    );
    assert.equal(droppedGrantIdentity.rowCount, 0, "claims grant identity constraint dropped");
    const droppedLineLimitFunction = await admin.query(
      "select to_regprocedure('warranty.enforce_claim_resolution_line_limit()') as name",
    );
    assert.equal(droppedLineLimitFunction.rows[0].name, null, "line limit function dropped");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0010");
    for (const table of ["claims", "claim_transitions", "claim_evidence"]) {
      const dropped = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by 0010 down`);
    }
    const keptGrantAfterClaims = await admin.query("select to_regclass('warranty.grants') as name");
    assert.equal(keptGrantAfterClaims.rows[0].name, "warranty.grants", "grants kept by 0010 down");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0009");
    for (const table of ["outbox_delivery", "outbox_message"]) {
      const dropped = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(dropped.rows[0].name, null, `${table} dropped by 0009 down`);
    }
    const keptGrantAfterOutbox = await admin.query("select to_regclass('warranty.grants') as name");
    assert.equal(keptGrantAfterOutbox.rows[0].name, "warranty.grants", "grants kept by 0009 down");
    const coordinatorUsage = await admin.query(
      "select has_schema_privilege('erp_outbox_coordinator', 'warranty', 'USAGE') as usage",
    );
    assert.equal(coordinatorUsage.rows[0].usage, false, "coordinator usage revoked by 0009 down");
    const coordinatorRoleKept = await admin.query(
      "select 1 from pg_roles where rolname = 'erp_outbox_coordinator'",
    );
    assert.equal(coordinatorRoleKept.rowCount, 1, "coordinator role kept by 0009 down");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0008");
    const droppedSlices = await admin.query(
      "select to_regclass('warranty.grant_invoice_slices') as name",
    );
    assert.equal(droppedSlices.rows[0].name, null);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0007");
    const inboxDropped = await admin.query("select to_regclass('warranty.inbox_message') as name");
    assert.equal(inboxDropped.rows[0].name, null, "inbox_message dropped by 0007 down");
    const grantsKept = await admin.query("select to_regclass('warranty.grants') as name");
    assert.equal(grantsKept.rows[0].name, "warranty.grants", "grants kept by 0007 down");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0006");
    for (const table of ["grant_activations", "grant_date_corrections", "grant_cancellations"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, `warranty.${table}`, `${table} kept by 0006 down`);
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0005");
    for (const table of ["grant_activations", "grant_date_corrections", "grant_cancellations"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, null, `${table} dropped by 0005 down`);
    }
    const keptGrant = await admin.query(
      "select count(*)::int as count from warranty.grants where id = 'kept-grant'",
    );
    assert.equal(keptGrant.rows[0].count, 1);
    const freedIndex = await admin.query(
      "select to_regclass('warranty.grants_ends_at_idx') as name",
    );
    assert.equal(freedIndex.rows[0].name, null);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0004");
    for (const table of ["grants", "grant_evidence", "idempotency_keys"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, `warranty.${table}`, `${table} kept by 0004 down`);
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0003");
    for (const table of ["grants", "grant_evidence", "idempotency_keys"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, `warranty.${table}`, `${table} kept by 0003 down`);
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0002");
    for (const table of ["grants", "grant_evidence", "idempotency_keys"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, null, `${table} dropped by 0002 down`);
    }
    for (const table of ["policies", "policy_assignments", "policy_snapshots"]) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, `warranty.${table}`, `${table} kept by 0002 down`);
    }
    assert.equal(await rollbackLastWarrantyMigration(admin), "0001");
    for (const table of BUSINESS_TABLES) {
      const found = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(found.rows[0].name, null, `${table} dropped by down`);
    }
    const schema = await admin.query("select nspname from pg_namespace where nspname = 'warranty'");
    assert.equal(schema.rows.length, 1);
    const ledger = await admin.query(
      "select count(*)::int as count from warranty.schema_migrations",
    );
    assert.equal(ledger.rows[0].count, 0);
    assert.equal(await rollbackLastWarrantyMigration(admin), null);

    assert.deepEqual((await runWarrantyMigrations(admin)).applied, [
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
      "0013",
      "0014",
      "0015",
      "0016",
      "0017",
    ]);
    const recreated = await admin.query("select to_regclass('warranty.policies') as name");
    assert.equal(recreated.rows[0].name, "warranty.policies");
    const recreatedGrants = await admin.query("select to_regclass('warranty.grants') as name");
    assert.equal(recreatedGrants.rows[0].name, "warranty.grants");
    const recreatedLifecycle = await admin.query(
      "select to_regclass('warranty.grant_activations') as name",
    );
    assert.equal(recreatedLifecycle.rows[0].name, "warranty.grant_activations");
    const recreatedInbox = await admin.query(
      "select to_regclass('warranty.inbox_message') as name",
    );
    assert.equal(recreatedInbox.rows[0].name, "warranty.inbox_message");
    for (const table of ["outbox_message", "outbox_delivery"]) {
      const recreatedTable = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(recreatedTable.rows[0].name, `warranty.${table}`, `${table} recreated`);
    }
    for (const table of ["claims", "claim_transitions", "claim_evidence"]) {
      const recreatedTable = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(recreatedTable.rows[0].name, `warranty.${table}`, `${table} recreated`);
    }
    for (const table of [
      "claim_resolutions",
      "claim_resolution_revisions",
      "claim_resolution_lines",
      "claim_executions",
      "claim_coverage_transfers",
      "grant_coverage_reservations",
    ]) {
      const recreatedTable = await admin.query(`select to_regclass('warranty.${table}') as name`);
      assert.equal(recreatedTable.rows[0].name, `warranty.${table}`, `${table} recreated`);
    }
    const triggerDefinition = await admin.query(
      "select pg_get_functiondef('warranty.reject_grant_mutation()'::regprocedure) as definition",
    );
    assert.match(triggerDefinition.rows[0].definition, /historical_state/);
    assert.match(triggerDefinition.rows[0].definition, /occurred_at/);
    assert.match(triggerDefinition.rows[0].definition, /replacement_provenance/);
  } finally {
    await admin.end();
  }
});

test("migrations: two concurrent runners apply each migration once", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    const results = await Promise.all([
      runWarrantyMigrations(admin, { appliedBy: "left" }),
      runWarrantyMigrations(admin, { appliedBy: "right" }),
    ]);
    assert.deepEqual(results.flatMap((result) => result.applied).toSorted(), [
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
      "0013",
      "0014",
      "0015",
      "0016",
      "0017",
    ]);
    const ledger = await admin.query(
      "select version from warranty.schema_migrations order by version",
    );
    assert.deepEqual(
      ledger.rows.map((row) => row.version),
      [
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
        "0013",
        "0014",
        "0015",
        "0016",
        "0017",
      ],
    );
  } finally {
    await admin.end();
  }
});

test("migrations: 0013 backfills reservation baselines, guards baseline immutability and rolls back", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    await admin.query("create schema warranty");
    await admin.query(
      `create table warranty.schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now(),
        applied_by text not null
      )`,
    );
    for (const migration of loadWarrantyMigrations()) {
      if (migration.version > "0012") continue;
      await admin.query(readFileSync(migration.up, "utf8"));
      await admin.query(
        `insert into warranty.schema_migrations (version, name, checksum, applied_by)
         values ($1, $2, $3, $4)`,
        [migration.version, migration.name, migration.checksum, "upgrade-test"],
      );
    }
    const beforeUpgrade = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(beforeUpgrade.rows.length, 0, "0012 schema has no executed_baseline");

    const seed = await admin.connect();
    try {
      await seed.query("begin");
      await seed.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await seed.query(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, producer, fact_kind, fact_id)
         values ('company-a', 'upgrade-grant', 'issued', 'quantity', 'sellable-1', '20',
                 'counterparty-1', '{}'::jsonb, 'manual', 'manual', '2026-02-01T00:00:00Z',
                 'host', 'fact', 'upgrade-fact-1')`,
      );
      await seed.query(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version)
         values ('company-a', 'upgrade-claim', 'upgrade-grant', 'counterparty-1', '20',
                 'semilla de upgrade', 'open', 'actor-seed', '2026-03-10T10:00:00Z', 1)`,
      );
      await seed.query(
        `insert into warranty.claim_resolution_revisions
           (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
         values ('company-a', 'upgrade-claim', 1, 2, 'actor-seed', 'Inicial',
                 '2026-03-10T11:00:00Z'),
                ('company-a', 'upgrade-claim', 2, 2, 'actor-seed', 'Revision',
                 '2026-03-16T11:00:00Z')`,
      );
      await seed.query(
        `insert into warranty.claim_resolution_lines
           (company_id, claim_id, revision, line_id, kind, quantity, effect)
         values ('company-a', 'upgrade-claim', 1, 'L1', 'repair', '10', 'preserve'),
                ('company-a', 'upgrade-claim', 1, 'L2', 'refund', '10', 'preserve'),
                ('company-a', 'upgrade-claim', 2, 'L1', 'repair', '10', 'preserve'),
                ('company-a', 'upgrade-claim', 2, 'L2', 'refund', '10', 'preserve')`,
      );
      await seed.query(
        `insert into warranty.claim_resolutions (company_id, claim_id, current_revision)
         values ('company-a', 'upgrade-claim', 2)`,
      );
      await seed.query(
        `insert into warranty.grant_coverage_reservations
           (company_id, grant_id, claim_id, revision, line_id, quantity, status,
            created_at, released_at, released_actor_id, release_reason)
         values ('company-a', 'upgrade-grant', 'upgrade-claim', 1, 'L1', '10', 'consumed',
                 '2026-03-15T10:00:00Z', '2026-03-15T12:00:00Z', 'actor-seed', 'Cierre'),
                ('company-a', 'upgrade-grant', 'upgrade-claim', 2, 'L1', '10', 'active',
                 '2026-03-17T10:00:00Z', null, null, null)`,
      );
      await seed.query(
        `insert into warranty.claim_executions
           (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
            reference_source, reference_resource_type, reference_resource_id,
            occurred_at, recorded_at, actor_id, process)
         values
           ('company-a', 'upgrade-exec-1', 'upgrade-grant', 'upgrade-claim', 1, 'L1', 'repair',
            'preserve', '1.500', 'workorder', 'work-order', 'upgrade-ref-1',
            '2026-03-14T09:00:00Z', '2026-03-14T08:00:00Z', 'actor-exec', 'test'),
           ('company-a', 'upgrade-exec-2', 'upgrade-grant', 'upgrade-claim', 1, 'L1', 'repair',
            'preserve', '1', 'workorder', 'work-order', 'upgrade-ref-2',
            '2026-03-13T09:00:00Z', '2026-03-13T10:00:00Z', 'actor-exec', 'test'),
           ('company-a', 'upgrade-exec-3', 'upgrade-grant', 'upgrade-claim', 1, 'L1', 'repair',
            'preserve', '2', 'workorder', 'work-order', 'upgrade-ref-3',
            '2026-03-14T10:00:00Z', '2026-03-15T11:00:00Z', 'actor-exec', 'test'),
           ('company-a', 'upgrade-exec-4', 'upgrade-grant', 'upgrade-claim', 1, 'L1', 'repair',
            'preserve', '0.25', 'workorder', 'work-order', 'upgrade-ref-4',
            '2026-03-16T00:00:00Z', '2026-03-14T12:00:00Z', 'actor-exec', 'test'),
           ('company-a', 'upgrade-exec-5', 'upgrade-grant', 'upgrade-claim', 2, 'L1', 'repair',
            'preserve', '0.5', 'workorder', 'work-order', 'upgrade-ref-5',
            '2026-03-17T09:00:00Z', '2026-03-17T09:00:00Z', 'actor-exec', 'test'),
           ('company-a', 'upgrade-exec-6', 'upgrade-grant', 'upgrade-claim', 2, 'L1', 'repair',
            'preserve', '4', 'workorder', 'work-order', 'upgrade-ref-6',
            '2026-03-18T00:00:00Z', '2026-03-17T11:00:00Z', 'actor-exec', 'test')`,
      );
      await seed.query("commit");
    } catch (error) {
      await seed.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      seed.release();
    }

    assert.deepEqual((await runWarrantyMigrations(admin, { appliedBy: "upgrade-test" })).applied, [
      "0013",
      "0014",
      "0015",
      "0016",
      "0017",
    ]);
    const baselineColumn = await admin.query(
      `select is_nullable, data_type, column_default from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(baselineColumn.rows[0]?.is_nullable, "NO");
    assert.equal(baselineColumn.rows[0]?.data_type, "text");
    assert.match(baselineColumn.rows[0]?.column_default ?? "", /0/);

    const provenanceColumn = await admin.query(
      `select is_nullable, data_type from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grants'
          and column_name = 'replacement_provenance'`,
    );
    assert.deepEqual(provenanceColumn.rows[0], { is_nullable: "YES", data_type: "jsonb" });
    const baselines = await admin.query(
      `select revision, line_id, executed_baseline
         from warranty.grant_coverage_reservations
        where company_id = 'company-a' and claim_id = 'upgrade-claim'
        order by revision asc, line_id collate "C" asc`,
    );
    assert.deepEqual(baselines.rows, [
      { revision: 1, line_id: "L1", executed_baseline: "2.5" },
      { revision: 2, line_id: "L1", executed_baseline: "5.25" },
    ]);
    for (const row of baselines.rows) {
      assert.match(row.executed_baseline, /^[0-9]+(\.[0-9]{1,12})?$/);
    }
    const inserted = await admin.query(
      `insert into warranty.grant_coverage_reservations
         (company_id, grant_id, claim_id, revision, line_id, quantity, status, created_at)
       values ('company-a', 'upgrade-grant', 'upgrade-claim', 2, 'L2', '10', 'active',
               '2026-03-18T10:00:00Z')
       returning executed_baseline`,
    );
    assert.equal(inserted.rows[0].executed_baseline, "0");

    await admin.query("begin");
    try {
      await assert.rejects(
        admin.query(
          `update warranty.grant_coverage_reservations
              set executed_baseline = '6'
            where company_id = 'company-a' and claim_id = 'upgrade-claim'
              and revision = 2 and line_id = 'L1'`,
        ),
        (error) => error.code === "55000" && /baseline|immutable/i.test(error.message),
      );
    } finally {
      await admin.query("rollback");
    }

    assert.equal(await rollbackLastWarrantyMigration(admin), "0017");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0016");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0015");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0014");
    const droppedUpgradeTransfers = await admin.query(
      "select to_regclass('warranty.claim_coverage_transfers') as name",
    );
    assert.equal(droppedUpgradeTransfers.rows[0].name, null);
    const keptUpgradeBaseline = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(keptUpgradeBaseline.rows.length, 1);
    assert.equal(await rollbackLastWarrantyMigration(admin), "0013");
    const droppedColumn = await admin.query(
      `select column_name from information_schema.columns
        where table_schema = 'warranty' and table_name = 'grant_coverage_reservations'
          and column_name = 'executed_baseline'`,
    );
    assert.equal(droppedColumn.rows.length, 0, "executed_baseline dropped by 0013 down");
    const droppedConstraint = await admin.query(
      `select 1 from pg_constraint
        where conrelid = 'warranty.grant_coverage_reservations'::regclass
          and conname = 'grant_coverage_reservations_baseline_check'`,
    );
    assert.equal(droppedConstraint.rowCount, 0, "baseline check dropped by 0013 down");
    const restoredGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_coverage_reservation_mutation()'::regprocedure) as definition",
    );
    assert.doesNotMatch(restoredGuard.rows[0].definition, /executed_baseline/);
    assert.match(restoredGuard.rows[0].definition, /released_at < old\.created_at/);
    const preserved = await admin.query(
      `select count(*)::int as count from warranty.grant_coverage_reservations
        where company_id = 'company-a' and claim_id = 'upgrade-claim'`,
    );
    assert.equal(preserved.rows[0].count, 3, "0013 down preserves reservation rows");

    assert.deepEqual((await runWarrantyMigrations(admin)).applied, [
      "0013",
      "0014",
      "0015",
      "0016",
      "0017",
    ]);
    const reappliedBaselines = await admin.query(
      `select revision, line_id, executed_baseline
         from warranty.grant_coverage_reservations
        where company_id = 'company-a' and claim_id = 'upgrade-claim'
        order by revision asc, line_id collate "C" asc`,
    );
    assert.deepEqual(reappliedBaselines.rows, [
      { revision: 1, line_id: "L1", executed_baseline: "2.5" },
      { revision: 2, line_id: "L1", executed_baseline: "5.25" },
      { revision: 2, line_id: "L2", executed_baseline: "0" },
    ]);
    const upgradedGuard = await admin.query(
      "select pg_get_functiondef('warranty.enforce_coverage_reservation_mutation()'::regprocedure) as definition",
    );
    assert.match(upgradedGuard.rows[0].definition, /executed_baseline/);
  } finally {
    await admin.end();
  }
});

test("migrations: 0015 normalizes legacy replacement coverage, backfills effectiveAt and rolls back safely", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    await admin.query("create schema warranty");
    await admin.query(
      `create table warranty.schema_migrations (
        version text primary key,
        name text not null,
        checksum text not null,
        applied_at timestamptz not null default now(),
        applied_by text not null
      )`,
    );
    for (const migration of loadWarrantyMigrations()) {
      if (migration.version > "0014") continue;
      await admin.query(readFileSync(migration.up, "utf8"));
      await admin.query(
        `insert into warranty.schema_migrations (version, name, checksum, applied_by)
         values ($1, $2, $3, $4)`,
        [migration.version, migration.name, migration.checksum, "legacy-upgrade-test"],
      );
    }
    const snapshot = JSON.stringify({
      replacementPolicy: "restart",
      term: { length: 1, unit: "month" },
    });
    const seed = await admin.connect();
    try {
      await seed.query("begin");
      await seed.query("select set_config('app.company_id', $1, true)", ["company-a"]);
      await seed.query(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, starts_at, ends_at, actor_id, reason)
         values ('company-a', 'legacy-source', 'issued', 'quantity', 'sellable-1', '2',
                 'counterparty-1', $1::jsonb, 'manual', 'manual', '2026-03-01T00:00:00Z',
                 '2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z', 'actor-seed', 'origen')`,
        [snapshot],
      );
      await seed.query(
        `insert into warranty.claims
           (company_id, id, grant_id, counterparty_id, quantity, description, status,
            actor_id, opened_at, version)
         values ('company-a', 'legacy-claim', 'legacy-source', 'counterparty-1', '2',
                 'reemplazo legado', 'approved', 'actor-seed', '2026-03-01T10:00:00Z', 4)`,
      );
      await seed.query(
        `insert into warranty.claim_resolution_revisions
           (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
         values ('company-a', 'legacy-claim', 1, 1, 'actor-seed', 'Reemplazo',
                 '2026-03-02T10:00:00Z')`,
      );
      await seed.query(
        `insert into warranty.claim_resolution_lines
           (company_id, claim_id, revision, line_id, kind, quantity, effect)
         values ('company-a', 'legacy-claim', 1, '1', 'replacement', '2', 'transfer')`,
      );
      await seed.query(
        `insert into warranty.claim_resolutions (company_id, claim_id, current_revision)
         values ('company-a', 'legacy-claim', 1)`,
      );
      await seed.query(
        `insert into warranty.claim_executions
           (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
            reference_source, reference_resource_type, reference_resource_id, occurred_at,
            recorded_at, actor_id)
         values ('company-a', 'legacy-exec', 'legacy-source', 'legacy-claim', 1, '1',
                 'replacement', 'transfer', '2', 'host', 'replacement-delivery', 'legacy-rd',
                 '2026-03-07T10:00:00Z', '2026-03-08T05:00:00Z', 'actor-exec')`,
      );
      await seed.query(
        `insert into warranty.grants
           (company_id, id, direction, subject_kind, sellable_id, quantity, counterparty_id,
            snapshot, origin, starts_on, recorded_at, occurred_at, starts_at, ends_at,
            replacement_provenance)
         values ('company-a', 'legacy-successor', 'issued', 'quantity', 'sellable-2', '2',
                 'counterparty-1', $1::jsonb, 'replacement', 'manual',
                 '2026-03-08T05:00:00Z', '2026-03-07T10:00:00Z',
                 '2026-03-08T05:00:00Z', '2026-04-08T05:00:00Z',
                 '{"previousGrantId":"legacy-source","claimId":"legacy-claim",
                   "resolutionRevision":1,"lineId":"1","executionId":"legacy-exec",
                   "transferId":"legacy-transfer",
                   "reference":{"source":"host","resourceType":"replacement-delivery",
                   "resourceId":"legacy-rd"}}'::jsonb)`,
        [snapshot],
      );
      await seed.query(
        `insert into warranty.claim_coverage_transfers
           (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
            execution_id, quantity, occurred_at, recorded_at, continuity_policy,
            successor_starts_at, successor_ends_at, actor_id, reason, reference_source,
            reference_resource_type, reference_resource_id)
         values ('company-a', 'legacy-transfer', 'legacy-source', 'legacy-successor',
                 'legacy-claim', 1, '1', 'legacy-exec', '2',
                 '2026-03-07T10:00:00Z', '2026-03-08T05:00:00Z', 'restart',
                 '2026-03-08T05:00:00Z', '2026-04-08T05:00:00Z', 'actor-exec', null,
                 'host', 'replacement-delivery', 'legacy-rd')`,
      );
      await seed.query("commit");
    } catch (error) {
      await seed.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      seed.release();
    }

    await admin.query("set time zone 'America/New_York'");
    assert.deepEqual((await runWarrantyMigrations(admin, { appliedBy: "upgrade-test" })).applied, [
      "0015",
      "0016",
      "0017",
    ]);
    const upgradedTransfer = await admin.query(
      `select to_char(successor_starts_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(successor_ends_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at
         from warranty.claim_coverage_transfers
        where company_id = 'company-a' and id = 'legacy-transfer'`,
    );
    assert.deepEqual(upgradedTransfer.rows[0], {
      starts_at: "2026-03-07T10:00:00.000Z",
      ends_at: "2026-04-07T10:00:00.000Z",
    });
    const upgradedGrant = await admin.query(
      `select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at,
              replacement_provenance->>'effectiveAt' as effective_at
         from warranty.grants
        where company_id = 'company-a' and id = 'legacy-successor'`,
    );
    assert.deepEqual(upgradedGrant.rows[0], {
      starts_at: "2026-03-07T10:00:00.000Z",
      ends_at: "2026-04-07T10:00:00.000Z",
      effective_at: "2026-03-08T05:00:00.000Z",
    });

    assert.equal(await rollbackLastWarrantyMigration(admin), "0017");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0016");
    assert.equal(await rollbackLastWarrantyMigration(admin), "0015");
    const downgradedTransfer = await admin.query(
      `select to_char(successor_starts_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(successor_ends_at at time zone 'UTC',
                'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at
         from warranty.claim_coverage_transfers
        where company_id = 'company-a' and id = 'legacy-transfer'`,
    );
    assert.deepEqual(downgradedTransfer.rows[0], {
      starts_at: "2026-03-08T05:00:00.000Z",
      ends_at: "2026-04-08T05:00:00.000Z",
    });
    const downgradedGrant = await admin.query(
      `select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as starts_at,
              to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ends_at,
              replacement_provenance ? 'effectiveAt' as has_effective_at
         from warranty.grants
        where company_id = 'company-a' and id = 'legacy-successor'`,
    );
    assert.deepEqual(downgradedGrant.rows[0], {
      starts_at: "2026-03-08T05:00:00.000Z",
      ends_at: "2026-04-08T05:00:00.000Z",
      has_effective_at: false,
    });
    assert.deepEqual((await runWarrantyMigrations(admin)).applied, ["0015", "0016", "0017"]);
  } finally {
    await admin.end();
  }
});

test("migrations: checksum mismatch and missing applied migrations are rejected", async () => {
  const admin = poolFor(adminUrl);
  try {
    await admin.query("drop schema if exists warranty cascade");
    await runWarrantyMigrations(admin);
    await admin.query(
      "update warranty.schema_migrations set checksum = repeat('0', 64) where version = '0001'",
    );
    await assert.rejects(runWarrantyMigrations(admin), (error) => {
      assert.ok(error instanceof WarrantyPostgresError);
      assert.equal(error.name, "WarrantyMigrationError");
      assert.match(error.message, /migration 0001 changed after it was applied/);
      return true;
    });

    await admin.query("drop schema if exists warranty cascade");
    await runWarrantyMigrations(admin);
    await admin.query(
      `insert into warranty.schema_migrations (version, name, checksum, applied_by)
       values ('0099', 'ghost', repeat('a', 64), 'migration-test')`,
    );
    await assert.rejects(runWarrantyMigrations(admin), (error) => {
      assert.ok(error instanceof WarrantyPostgresError);
      assert.equal(error.name, "WarrantyMigrationError");
      assert.match(error.message, /migration 0099 is applied but missing from the repository/);
      return true;
    });
  } finally {
    await admin.end();
  }
});
