import {
  GrantApplicationError,
  GrantError,
  type EvidenceReference,
  type GrantId,
  type GrantSourceFact,
  type WarrantyGrant,
  type WarrantyGrantRepository,
} from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import { WarrantyPostgresError } from "./errors.js";
import type { PgSession } from "./pg-session.js";
import { grantFromRow, type GrantEvidenceRow, type GrantRow } from "./grant-rows.js";

const GRANT_COLUMNS =
  "id, direction, subject_kind, sellable_id, unit_id, quantity, physical_references, " +
  "counterparty_id, snapshot, origin, starts_on, recorded_at, occurred_at, starts_at, ends_at, " +
  "producer, fact_kind, fact_id, source_document_id, source_line_id, source_unit_id, actor_id, " +
  "reason, historical_state, historical_fact_verified, replacement_provenance";

const EVIDENCE_COLUMNS = "grant_id, document_id, kind, description, added_at, actor_id";

interface EvidenceWithGrantRow extends GrantEvidenceRow {
  readonly grant_id: string;
}

export function createWarrantyGrantRepositories(
  session: PgSession,
  companyId: string,
): { readonly grants: WarrantyGrantRepository } {
  return { grants: createGrantRepository(session, companyId) };
}

function createGrantRepository(session: PgSession, companyId: string): WarrantyGrantRepository {
  return {
    async insert(grant, registrationFingerprint) {
      return session.withCompany(async (client) => {
        const inserted = await client.query(
          `insert into warranty.grants
             (company_id, id, direction, subject_kind, sellable_id, unit_id, quantity,
              physical_references, counterparty_id, snapshot, origin, starts_on, recorded_at,
              occurred_at, starts_at, ends_at, producer, fact_kind, fact_id, source_document_id,
              source_line_id, source_unit_id, actor_id, reason, historical_state,
              historical_fact_verified, registration_fingerprint, replacement_provenance)
           values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11, $12, $13, $14,
                   $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28::jsonb)
           on conflict do nothing`,
          grantInsertValues(companyId, grant, registrationFingerprint),
        );
        if ((inserted.rowCount ?? 0) === 1) {
          for (const evidence of grant.evidence) {
            await insertEvidenceRow(client, companyId, grant.id.value, evidence);
          }
          return { status: "created", grant, registrationFingerprint };
        }
        const existingById = await findGrantByIdWithClient(client, grant.id);
        if (existingById !== null) {
          if (
            grant.sourceFact !== undefined &&
            existingById.sourceFact !== undefined &&
            grant.sourceFact.equals(existingById.sourceFact)
          ) {
            return {
              status: "existing",
              grant: existingById,
              registrationFingerprint: await registrationFingerprintOf(client, grant.id.value),
            };
          }
          throw GrantApplicationError.grantIdAlreadyExists(grant.id.value);
        }
        if (grant.sourceFact !== undefined) {
          const existing = await findGrantBySourceWithClient(client, grant.sourceFact);
          if (existing !== null) {
            return {
              status: "existing",
              grant: existing,
              registrationFingerprint: await registrationFingerprintOf(client, existing.id.value),
            };
          }
        }
        throw WarrantyPostgresError.invalidRow(
          "conflicting grant insert did not find an existing row under the current scope",
        );
      });
    },
    async findById(id) {
      return session.withCompany(async (client) => findGrantByIdWithClient(client, id));
    },
    async findBySourceFact(sourceFact) {
      return session.withCompany(async (client) => findGrantBySourceWithClient(client, sourceFact));
    },
    async list(criteria = {}) {
      return session.withCompany(async (client) => {
        const conditions: string[] = [];
        const values: unknown[] = [];
        const add = (sql: string, value: unknown): void => {
          values.push(value);
          conditions.push(sql.replace("$?", `$${values.length}`));
        };
        if (criteria.direction !== undefined) add("direction = $?", criteria.direction);
        if (criteria.sellableId !== undefined) add("sellable_id = $?", criteria.sellableId.value);
        if (criteria.counterpartyId !== undefined) {
          add("counterparty_id = $?", criteria.counterpartyId.value);
        }
        if (criteria.unitId !== undefined) add("unit_id = $?", criteria.unitId.value);
        if (criteria.origin !== undefined) add("origin = $?", criteria.origin);
        if (criteria.sourceDocumentId !== undefined) {
          add("source_document_id = $?", criteria.sourceDocumentId);
        }
        if (criteria.physicalReference !== undefined) {
          values.push(criteria.physicalReference.type, criteria.physicalReference.value);
          const typeIndex = values.length - 1;
          const valueIndex = values.length;
          conditions.push(
            `exists (select 1 from jsonb_array_elements(physical_references) elem ` +
              `where elem->>'type' = $${typeIndex} and elem->>'value' = $${valueIndex})`,
          );
        }
        const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
        const result = await client.query<GrantRow>(
          `select ${GRANT_COLUMNS} from warranty.grants${where}
            order by id collate "C"`,
          values,
        );
        const evidence = await loadEvidence(
          client,
          result.rows.map((row) => row.id),
        );
        return result.rows.map((row) => grantFromRow(row, evidence.get(row.id) ?? []));
      });
    },
    async addEvidence(grantId, evidence) {
      return session.withCompany(async (client) => {
        try {
          await insertEvidenceRow(client, companyId, grantId.value, evidence);
        } catch (error) {
          const { code, constraint } = sqlError(error);
          if (code === "23505" && constraint === "grant_evidence_pkey") {
            throw GrantError.duplicateEvidence(evidence.documentId);
          }
          if (code === "23503" && constraint === "grant_evidence_grant_fk") {
            throw GrantApplicationError.grantNotFound(grantId.value);
          }
          throw error;
        }
        const updated = await findGrantByIdWithClient(client, grantId);
        if (updated === null) {
          throw GrantApplicationError.grantNotFound(grantId.value);
        }
        return updated;
      });
    },
    async removeEvidence(grantId, removal) {
      return session.withCompany(async (client) => {
        const existing = await client.query("select 1 from warranty.grants where id = $1", [
          grantId.value,
        ]);
        if ((existing.rowCount ?? 0) === 0) {
          throw GrantApplicationError.grantNotFound(grantId.value);
        }
        const written = await client.query(
          `update warranty.grant_evidence
              set removed_at = $3,
                  removed_actor_id = $4,
                  removal_reason = $5
            where grant_id = $1 and document_id = $2 and removed_at is null`,
          [
            grantId.value,
            removal.documentId,
            removal.removedAt.toISOString(),
            removal.actorId,
            removal.reason,
          ],
        );
        if ((written.rowCount ?? 0) === 0) {
          throw GrantError.evidenceNotFound(removal.documentId);
        }
        const updated = await findGrantByIdWithClient(client, grantId);
        if (updated === null) {
          throw GrantApplicationError.grantNotFound(grantId.value);
        }
        return updated;
      });
    },
  };
}

function grantInsertValues(
  companyId: string,
  grant: WarrantyGrant,
  registrationFingerprint: string,
): unknown[] {
  const sourceFact = grant.sourceFact;
  return [
    companyId,
    grant.id.value,
    grant.direction,
    grant.subject.kind,
    grant.subject.sellableId.value,
    grant.subject.unitId?.value ?? null,
    grant.subject.quantity.toDecimal(),
    JSON.stringify(grant.subject.physicalReferences.map((reference) => reference.toJSON())),
    grant.counterpartyId.value,
    JSON.stringify(grant.snapshot.toJSON()),
    grant.origin,
    grant.startsOn,
    grant.recordedAt.toISOString(),
    grant.occurredAt?.toISOString() ?? null,
    grant.startsAt?.toISOString() ?? null,
    grant.endsAt?.toISOString() ?? null,
    sourceFact?.producer ?? null,
    sourceFact?.factKind ?? null,
    sourceFact?.factId ?? null,
    sourceFact?.sourceDocumentId ?? null,
    sourceFact?.sourceLineId ?? null,
    sourceFact?.unitId?.value ?? null,
    grant.actorId ?? null,
    grant.reason ?? null,
    grant.historicalState ?? null,
    grant.historicalFactVerified,
    registrationFingerprint,
    grant.replacementProvenance === undefined
      ? null
      : JSON.stringify(grant.replacementProvenance.toJSON()),
  ];
}

async function registrationFingerprintOf(
  client: PoolClient,
  grantId: string,
): Promise<string | null> {
  const result = await client.query<{ readonly registration_fingerprint: string | null }>(
    "select registration_fingerprint from warranty.grants where id = $1",
    [grantId],
  );
  return result.rows[0]?.registration_fingerprint ?? null;
}

async function insertEvidenceRow(
  client: PoolClient,
  companyId: string,
  grantId: string,
  evidence: EvidenceReference,
): Promise<void> {
  await client.query(
    `insert into warranty.grant_evidence
       (company_id, grant_id, document_id, kind, description, added_at, actor_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      companyId,
      grantId,
      evidence.documentId,
      evidence.kind,
      evidence.description ?? null,
      evidence.addedAt.toISOString(),
      evidence.actorId,
    ],
  );
}

async function findGrantByIdWithClient(
  client: PoolClient,
  id: GrantId,
): Promise<WarrantyGrant | null> {
  const result = await client.query<GrantRow>(
    `select ${GRANT_COLUMNS} from warranty.grants where id = $1`,
    [id.value],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const evidence = await loadEvidence(client, [row.id]);
  return grantFromRow(row, evidence.get(row.id) ?? []);
}

async function findGrantBySourceWithClient(
  client: PoolClient,
  sourceFact: GrantSourceFact,
): Promise<WarrantyGrant | null> {
  const result = await client.query<GrantRow>(
    `select ${GRANT_COLUMNS} from warranty.grants
      where producer = $1
        and fact_kind = $2
        and fact_id = $3
        and coalesce(source_line_id, '') = coalesce($4::text, '')
        and coalesce(source_unit_id, '') = coalesce($5::text, '')
      limit 1`,
    [
      sourceFact.producer,
      sourceFact.factKind,
      sourceFact.factId,
      sourceFact.sourceLineId ?? null,
      sourceFact.unitId?.value ?? null,
    ],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  const evidence = await loadEvidence(client, [row.id]);
  return grantFromRow(row, evidence.get(row.id) ?? []);
}

async function loadEvidence(
  client: PoolClient,
  grantIds: readonly string[],
): Promise<Map<string, GrantEvidenceRow[]>> {
  const grouped = new Map<string, GrantEvidenceRow[]>();
  if (grantIds.length === 0) return grouped;
  const result = await client.query<EvidenceWithGrantRow>(
    `select ${EVIDENCE_COLUMNS} from warranty.grant_evidence
      where grant_id = any($1::text[]) and removed_at is null
      order by document_id collate "C"`,
    [grantIds],
  );
  for (const row of result.rows) {
    const list = grouped.get(row.grant_id);
    if (list === undefined) {
      grouped.set(row.grant_id, [row]);
    } else {
      list.push(row);
    }
  }
  return grouped;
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
