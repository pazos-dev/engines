import {
  ClaimApplicationError,
  ClaimError,
  type ClaimExternalAuthorization,
  type ClaimId,
  type ClaimListCriteria,
  type ClaimMutation,
  type ClaimRepository,
  type ClaimTransition,
  type WarrantyClaim,
} from "@pazos-dev/warranty-core";
import type { PoolClient } from "pg";

import type { PgSession } from "./pg-session.js";
import {
  claimFromRow,
  evidenceHistoryFromRow,
  type ClaimEvidenceRow,
  type ClaimRow,
  type ClaimTransitionRow,
} from "./claim-rows.js";

const CLAIM_COLUMNS =
  "c.id, c.grant_id, c.counterparty_id, c.quantity, c.description, c.status, c.actor_id, " +
  "c.opened_at, c.closed_at, c.version, c.related_claim_id, c.authorization_reference, " +
  "c.authorization_reason, c.authorization_evidence_document_id";
const CLAIM_TRANSITIONS_AGGREGATE =
  "coalesce((select jsonb_agg(jsonb_build_object(" +
  "'claim_id', t.claim_id, 'version', t.version, 'previous_status', t.previous_status, " +
  "'new_status', t.new_status, 'recorded_at', to_char(t.recorded_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), 'actor_id', t.actor_id, " +
  "'reason', t.reason, 'authorization_reference', t.authorization_reference, " +
  "'authorization_reason', t.authorization_reason, " +
  "'authorization_evidence_document_id', t.authorization_evidence_document_id) " +
  "order by t.version) from warranty.claim_transitions t where t.claim_id = c.id), '[]'::jsonb) " +
  "as transitions_json";
const EVIDENCE_JSON_FIELDS =
  "'claim_id', e.claim_id, 'document_id', e.document_id, 'kind', e.kind, " +
  "'description', e.description, 'added_at', to_char(e.added_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), 'actor_id', e.actor_id, " +
  "'removed_at', case when e.removed_at is null then null else to_char(e.removed_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') end, 'removed_actor_id', e.removed_actor_id, " +
  "'removal_reason', e.removal_reason";
const CLAIM_ACTIVE_EVIDENCE_AGGREGATE =
  "coalesce((select jsonb_agg(jsonb_build_object(" +
  EVIDENCE_JSON_FIELDS +
  ') order by e.document_id collate "C") ' +
  "from warranty.claim_evidence e where e.claim_id = c.id and e.removed_at is null), '[]'::jsonb) " +
  "as evidence_json";
const CLAIM_ALL_EVIDENCE_AGGREGATE =
  "coalesce((select jsonb_agg(jsonb_build_object(" +
  EVIDENCE_JSON_FIELDS +
  ') order by e.added_at asc, e.document_id collate "C" asc) ' +
  "from warranty.claim_evidence e where e.claim_id = c.id), '[]'::jsonb) as all_evidence_json";
const CLAIM_AGGREGATES = `${CLAIM_TRANSITIONS_AGGREGATE}, ${CLAIM_ACTIVE_EVIDENCE_AGGREGATE}`;

export function createWarrantyClaimRepository(
  session: PgSession,
  companyId: string,
): ClaimRepository {
  return {
    async insert(claim) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.claims
               (company_id, id, grant_id, counterparty_id, quantity, description, status,
                actor_id, opened_at, closed_at, version, related_claim_id,
                authorization_reference, authorization_reason,
                authorization_evidence_document_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            claimInsertValues(companyId, claim),
          );
        } catch (error) {
          throw translateClaimInsert(error, claim);
        }
        for (const evidence of claim.evidence) {
          try {
            await insertEvidenceRow(client, companyId, claim.id.value, evidence);
          } catch (error) {
            throw translateEvidenceInsert(error, claim.id.value, evidence.documentId);
          }
        }
      });
    },
    async findById(id) {
      return session.withCompany(async (client) => findClaimByIdWithClient(client, id));
    },
    async update(claim, expectedVersion, mutation) {
      return session.withCompany(async (client) => {
        const updated = await client.query(
          `update warranty.claims
              set status = $3, closed_at = $4, version = $5
            where company_id = $1 and id = $2 and version = $6`,
          [
            companyId,
            claim.id.value,
            claim.status,
            claim.closedAt?.toISOString() ?? null,
            claim.version,
            expectedVersion,
          ],
        );
        if ((updated.rowCount ?? 0) === 0) {
          const current = await client.query<{ readonly version: number }>(
            "select version from warranty.claims where id = $1",
            [claim.id.value],
          );
          const row = current.rows[0];
          if (row === undefined) {
            throw ClaimApplicationError.claimNotFound(claim.id.value);
          }
          throw ClaimApplicationError.claimVersionConflict(
            claim.id.value,
            expectedVersion,
            row.version,
          );
        }
        await applyMutation(client, companyId, claim, mutation);
        return claim;
      });
    },
    async list(criteria = {}) {
      return session.withCompany(async (client) => {
        const result = await listClaimRows(client, criteria);
        return result.map((row) =>
          claimFromRow(row, row.transitions_json ?? [], row.evidence_json ?? []),
        );
      });
    },
    async readHistory(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<HistoryClaimRow>(
          `select ${CLAIM_COLUMNS}, ${CLAIM_AGGREGATES}, ${CLAIM_ALL_EVIDENCE_AGGREGATE}
             from warranty.claims c
            where c.id = $1`,
          [claimId.value],
        );
        const row = result.rows[0];
        if (row === undefined) return null;
        return {
          claim: claimFromRow(row, row.transitions_json ?? [], row.evidence_json ?? []),
          evidenceHistory: (row.all_evidence_json ?? []).map((evidenceRow) =>
            evidenceHistoryFromRow(evidenceRow),
          ),
        };
      });
    },
  };
}

interface AggregatedClaimRow extends ClaimRow {
  readonly transitions_json: readonly ClaimTransitionRow[] | null;
  readonly evidence_json: readonly ClaimEvidenceRow[] | null;
}

interface HistoryClaimRow extends AggregatedClaimRow {
  readonly all_evidence_json: readonly ClaimEvidenceRow[] | null;
}

async function findClaimByIdWithClient(
  client: PoolClient,
  id: ClaimId,
): Promise<WarrantyClaim | null> {
  const result = await client.query<AggregatedClaimRow>(
    `select ${CLAIM_COLUMNS}, ${CLAIM_AGGREGATES}
       from warranty.claims c
      where c.id = $1`,
    [id.value],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  return claimFromRow(row, row.transitions_json ?? [], row.evidence_json ?? []);
}

async function listClaimRows(
  client: PoolClient,
  criteria: ClaimListCriteria,
): Promise<AggregatedClaimRow[]> {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const add = (sql: string, value: unknown): void => {
    values.push(value);
    conditions.push(sql.replace("$?", `$${values.length}`));
  };
  if (criteria.grantId !== undefined) add("grant_id = $?", criteria.grantId.value);
  if (criteria.status !== undefined) add("status = $?", criteria.status);
  if (criteria.counterpartyId !== undefined) {
    add("counterparty_id = $?", criteria.counterpartyId.value);
  }
  if (criteria.relatedClaimId !== undefined) {
    add("related_claim_id = $?", criteria.relatedClaimId.value);
  }
  if (criteria.openedAtFrom !== undefined) {
    add("opened_at >= $?", criteria.openedAtFrom.toISOString());
  }
  if (criteria.openedAtTo !== undefined) {
    add("opened_at <= $?", criteria.openedAtTo.toISOString());
  }
  const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
  let pagination = "";
  if (criteria.limit !== undefined) {
    values.push(criteria.limit);
    pagination += ` limit $${values.length}`;
  }
  if (criteria.offset !== undefined) {
    values.push(criteria.offset);
    pagination += ` offset $${values.length}`;
  }
  const result = await client.query<AggregatedClaimRow>(
    `select ${CLAIM_COLUMNS}, ${CLAIM_AGGREGATES}
       from warranty.claims c${where}
      order by c.opened_at asc, c.id collate "C" asc${pagination}`,
    values,
  );
  return result.rows;
}

function claimInsertValues(companyId: string, claim: WarrantyClaim): unknown[] {
  const authorization = claim.externalAuthorization;
  return [
    companyId,
    claim.id.value,
    claim.grantId.value,
    claim.counterpartyId.value,
    claim.quantity.toDecimal(),
    claim.description,
    claim.status,
    claim.actorId,
    claim.openedAt.toISOString(),
    claim.closedAt?.toISOString() ?? null,
    claim.version,
    claim.relatedClaimId?.value ?? null,
    authorization?.reference ?? null,
    authorization?.reason ?? null,
    authorization?.evidenceDocumentId ?? null,
  ];
}

async function insertEvidenceRow(
  client: PoolClient,
  companyId: string,
  claimId: string,
  evidence: {
    readonly documentId: string;
    readonly kind: string;
    readonly description?: string;
    readonly addedAt: Date;
    readonly actorId: string;
  },
): Promise<void> {
  await client.query(
    `insert into warranty.claim_evidence
       (company_id, claim_id, document_id, kind, description, added_at, actor_id)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      companyId,
      claimId,
      evidence.documentId,
      evidence.kind,
      evidence.description ?? null,
      evidence.addedAt.toISOString(),
      evidence.actorId,
    ],
  );
}

async function applyMutation(
  client: PoolClient,
  companyId: string,
  claim: WarrantyClaim,
  mutation: ClaimMutation,
): Promise<void> {
  if (mutation.kind === "transition") {
    await insertTransitionRow(
      client,
      companyId,
      claim.id.value,
      claim.version,
      mutation.transition,
    );
    return;
  }
  if (mutation.kind === "evidenceAdded") {
    try {
      await insertEvidenceRow(client, companyId, claim.id.value, mutation.evidence);
    } catch (error) {
      throw translateEvidenceInsert(error, claim.id.value, mutation.evidence.documentId);
    }
    return;
  }
  const written = await client.query(
    `update warranty.claim_evidence
        set removed_at = $4, removed_actor_id = $5, removal_reason = $6
      where company_id = $1 and claim_id = $2 and document_id = $3 and removed_at is null`,
    [
      companyId,
      claim.id.value,
      mutation.documentId,
      mutation.removedAt.toISOString(),
      mutation.actorId,
      mutation.reason,
    ],
  );
  if ((written.rowCount ?? 0) === 0) {
    throw ClaimError.evidenceNotFound(mutation.documentId);
  }
}

async function insertTransitionRow(
  client: PoolClient,
  companyId: string,
  claimId: string,
  version: number,
  transition: ClaimTransition,
): Promise<void> {
  const authorization: ClaimExternalAuthorization | undefined = transition.externalAuthorization;
  await client.query(
    `insert into warranty.claim_transitions
       (company_id, claim_id, version, previous_status, new_status, recorded_at, actor_id,
        reason, authorization_reference, authorization_reason,
        authorization_evidence_document_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      companyId,
      claimId,
      version,
      transition.previousStatus,
      transition.newStatus,
      transition.at.toISOString(),
      transition.actorId,
      transition.reason ?? null,
      authorization?.reference ?? null,
      authorization?.reason ?? null,
      authorization?.evidenceDocumentId ?? null,
    ],
  );
}

function translateClaimInsert(error: unknown, claim: WarrantyClaim): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claims_pkey") {
    return ClaimApplicationError.claimAlreadyExists(claim.id.value);
  }
  if (code === "23503" && constraint === "claims_grant_fk") {
    return ClaimApplicationError.grantNotFound(claim.grantId.value);
  }
  if (code === "23503" && constraint === "claims_related_fk") {
    return ClaimApplicationError.claimNotFound(claim.relatedClaimId?.value ?? "");
  }
  return error;
}

function translateEvidenceInsert(error: unknown, claimId: string, documentId: string): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claim_evidence_pkey") {
    return ClaimError.duplicateEvidence(documentId);
  }
  if (code === "23503" && constraint === "claim_evidence_claim_fk") {
    return ClaimApplicationError.claimNotFound(claimId);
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
