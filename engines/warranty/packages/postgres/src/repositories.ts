import {
  AssignmentApplicationError,
  PolicyApplicationError,
  PolicyError,
  type AssignmentInsertResult,
  type AssignmentRepository,
  type PolicyId,
  type PolicyListCriteria,
  type WarrantyPolicyRepository,
  type WarrantyPolicyRepositories,
  type WarrantyPolicySnapshotRepository,
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";
import type { PgSession } from "./pg-session.js";
import {
  assignmentFromRow,
  policyFromRow,
  snapshotFromRow,
  type AssignmentRow,
  type PolicyRow,
  type SnapshotRow,
} from "./rows.js";

const POLICY_COLUMNS =
  "id, name, description, direction, starts_on, term_length, term_unit, coverage, " +
  "replacement_policy, active, version";
const ASSIGNMENT_COLUMNS = "id, policy_id, sellable_id, counterparty_id, active";
const SNAPSHOT_COLUMNS =
  "policy_id, policy_version, schema_version, name, description, direction, starts_on, " +
  "term_length, term_unit, coverage, replacement_policy, tracking";

export function createWarrantyPolicyRepositories(
  session: PgSession,
  companyId: string,
): WarrantyPolicyRepositories {
  return {
    policies: createPolicyRepository(session, companyId),
    assignments: createAssignmentRepository(session, companyId),
    snapshots: createSnapshotRepository(session, companyId),
  };
}

function createPolicyRepository(session: PgSession, companyId: string): WarrantyPolicyRepository {
  return {
    async insert(policy) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.policies
               (company_id, id, name, description, direction, starts_on, term_length, term_unit,
                coverage, replacement_policy, active, version)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
            [
              companyId,
              policy.id.value,
              policy.name,
              policy.description ?? null,
              policy.direction,
              policy.startsOn,
              policy.term.length.toString(),
              policy.term.unit,
              JSON.stringify(policy.coverage.toJSON()),
              policy.replacementPolicy,
              policy.active,
              policy.version,
            ],
          );
        } catch (error) {
          throw translatePolicyInsert(error, policy.id.value);
        }
      });
    },
    async update(policy, expectedVersion) {
      await session.withCompany(async (client) => {
        const written = await client.query(
          `update warranty.policies
              set name = $3,
                  description = $4,
                  direction = $5,
                  starts_on = $6,
                  term_length = $7,
                  term_unit = $8,
                  coverage = $9::jsonb,
                  replacement_policy = $10,
                  active = $11,
                  version = $12
            where id = $1 and version = $2`,
          [
            policy.id.value,
            expectedVersion,
            policy.name,
            policy.description ?? null,
            policy.direction,
            policy.startsOn,
            policy.term.length.toString(),
            policy.term.unit,
            JSON.stringify(policy.coverage.toJSON()),
            policy.replacementPolicy,
            policy.active,
            policy.version,
          ],
        );
        if ((written.rowCount ?? 0) > 0) return;

        const current = await client.query<{ version: number }>(
          "select version from warranty.policies where id = $1",
          [policy.id.value],
        );
        const row = current.rows[0];
        if (row === undefined) {
          throw PolicyApplicationError.policyNotFound(policy.id.value);
        }
        throw PolicyApplicationError.policyVersionConflict(
          policy.id.value,
          expectedVersion,
          row.version,
        );
      });
    },
    async findById(id) {
      return session.withCompany(async (client) => {
        const { rows } = await client.query<PolicyRow>(
          `select ${POLICY_COLUMNS} from warranty.policies where id = $1`,
          [id.value],
        );
        const row = rows[0];
        return row === undefined ? null : policyFromRow(row);
      });
    },
    async list(criteria: PolicyListCriteria = {}) {
      return session.withCompany(async (client) => {
        const conditions: string[] = [];
        const values: unknown[] = [];
        if (criteria.activeOnly === true) conditions.push("active");
        if (criteria.direction !== undefined) {
          values.push(criteria.direction);
          conditions.push(`direction = $${values.length}`);
        }
        if (criteria.policyIds !== undefined) {
          if (criteria.policyIds.length === 0) return [];
          values.push(criteria.policyIds.map((id) => id.value));
          conditions.push(`id = any($${values.length}::text[])`);
        }
        const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
        const { rows } = await client.query<PolicyRow>(
          `select ${POLICY_COLUMNS} from warranty.policies${where}
            order by id collate "C"`,
          values,
        );
        return rows.map(policyFromRow);
      });
    },
  };
}

function createAssignmentRepository(session: PgSession, companyId: string): AssignmentRepository {
  return {
    async insert(assignment): Promise<AssignmentInsertResult> {
      return session.withCompany(async (client) => {
        let inserted;
        try {
          inserted = await client.query(
            `insert into warranty.policy_assignments
               (company_id, id, policy_id, sellable_id, counterparty_id, active)
             values ($1, $2, $3, $4, $5, $6)
             on conflict on constraint policy_assignments_logical_key do nothing`,
            [
              companyId,
              assignment.id.value,
              assignment.policyId.value,
              assignment.sellableId.value,
              assignment.counterpartyId?.value ?? null,
              assignment.active,
            ],
          );
        } catch (error) {
          throw translateAssignmentInsert(error, assignment.policyId.value, assignment.id.value);
        }
        if ((inserted.rowCount ?? 0) === 1) {
          return { status: "created", assignment };
        }

        const { rows } = await client.query<AssignmentRow>(
          `select ${ASSIGNMENT_COLUMNS} from warranty.policy_assignments
            where policy_id = $1 and sellable_id = $2 and counterparty_id is not distinct from $3
            limit 1`,
          [
            assignment.policyId.value,
            assignment.sellableId.value,
            assignment.counterpartyId?.value ?? null,
          ],
        );
        const row = rows[0];
        if (row === undefined) {
          throw WarrantyPostgresError.invalidRow(
            "assignment logical conflict has no matching row under the current scope",
          );
        }
        return { status: "existing", assignment: assignmentFromRow(row) };
      });
    },
    async update(assignment) {
      await session.withCompany(async (client) => {
        const written = await client.query(
          "update warranty.policy_assignments set active = $2 where id = $1",
          [assignment.id.value, assignment.active],
        );
        if ((written.rowCount ?? 0) === 0) {
          throw AssignmentApplicationError.assignmentNotFound(assignment.id.value);
        }
      });
    },
    async findById(id) {
      return session.withCompany(async (client) => {
        const { rows } = await client.query<AssignmentRow>(
          `select ${ASSIGNMENT_COLUMNS} from warranty.policy_assignments where id = $1`,
          [id.value],
        );
        const row = rows[0];
        return row === undefined ? null : assignmentFromRow(row);
      });
    },
    async findBySellable(sellableId) {
      return session.withCompany(async (client) => {
        const { rows } = await client.query<AssignmentRow>(
          `select ${ASSIGNMENT_COLUMNS} from warranty.policy_assignments
            where sellable_id = $1
            order by id collate "C"`,
          [sellableId.value],
        );
        return rows.map(assignmentFromRow);
      });
    },
  };
}

function createSnapshotRepository(
  session: PgSession,
  companyId: string,
): WarrantyPolicySnapshotRepository {
  return {
    async insertOrGet(snapshot) {
      const policyId = snapshot.policyId;
      const policyVersion = snapshot.policyVersion;
      if (policyId === undefined || policyVersion === undefined) {
        throw PolicyError.invalidSnapshot("policy snapshot store requires a policy snapshot");
      }
      return session.withCompany(async (client) => {
        try {
          const inserted = await client.query<SnapshotRow>(
            `insert into warranty.policy_snapshots
               (company_id, policy_id, policy_version, schema_version, name, description,
                direction, starts_on, term_length, term_unit, coverage, replacement_policy,
                tracking)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)
             on conflict (company_id, policy_id, policy_version, tracking) do nothing
             returning ${SNAPSHOT_COLUMNS}`,
            [
              companyId,
              policyId.value,
              policyVersion,
              snapshot.schemaVersion,
              snapshot.name,
              snapshot.description ?? null,
              snapshot.direction,
              snapshot.startsOn,
              snapshot.term.length.toString(),
              snapshot.term.unit,
              JSON.stringify(snapshot.coverage.toJSON()),
              snapshot.replacementPolicy,
              snapshot.tracking,
            ],
          );
          const insertedRow = inserted.rows[0];
          if (insertedRow !== undefined) {
            return snapshotFromRow(insertedRow);
          }
          const existing = await client.query<SnapshotRow>(
            `select ${SNAPSHOT_COLUMNS} from warranty.policy_snapshots
              where policy_id = $1 and policy_version = $2 and tracking = $3`,
            [policyId.value, policyVersion, snapshot.tracking],
          );
          const row = existing.rows[0];
          if (row === undefined) {
            throw PolicyApplicationError.policySnapshotConflict(
              policyId.value,
              policyVersion,
              snapshot.tracking,
            );
          }
          const stored = snapshotFromRow(row);
          if (!stored.equals(snapshot)) {
            throw PolicyApplicationError.policySnapshotConflict(
              policyId.value,
              policyVersion,
              snapshot.tracking,
            );
          }
          return stored;
        } catch (error) {
          throw translateSnapshotInsert(error, policyId.value, policyVersion);
        }
      });
    },
    async findByVersion(policyId: PolicyId, policyVersion, tracking) {
      return session.withCompany(async (client) => {
        const { rows } = await client.query<SnapshotRow>(
          `select ${SNAPSHOT_COLUMNS} from warranty.policy_snapshots
            where policy_id = $1 and policy_version = $2 and tracking = $3`,
          [policyId.value, policyVersion, tracking],
        );
        const row = rows[0];
        return row === undefined ? null : snapshotFromRow(row);
      });
    },
  };
}

function translatePolicyInsert(error: unknown, policyId: string): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "policies_pkey") {
    return PolicyApplicationError.policyAlreadyExists(policyId);
  }
  return error;
}

function translateAssignmentInsert(
  error: unknown,
  policyId: string,
  assignmentId: string,
): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "policy_assignments_pkey") {
    return AssignmentApplicationError.assignmentIdAlreadyExists(assignmentId);
  }
  if (code === "23503" && constraint === "policy_assignments_policy_fk") {
    return PolicyApplicationError.policyNotFound(policyId);
  }
  return error;
}

function translateSnapshotInsert(error: unknown, policyId: string, policyVersion: number): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "policy_snapshots_pkey") {
    return PolicyApplicationError.policySnapshotConflict(policyId, policyVersion);
  }
  if (code === "23503" && constraint === "policy_snapshots_policy_fk") {
    return PolicyApplicationError.policyNotFound(policyId);
  }
  return error;
}

function sqlError(error: unknown): {
  readonly code: string | null;
  readonly constraint: string | null;
} {
  if (typeof error !== "object" || error === null) return { code: null, constraint: null };
  const candidate = error as { readonly code?: unknown; readonly constraint?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : null,
    constraint: typeof candidate.constraint === "string" ? candidate.constraint : null,
  };
}
