import {
  ClaimApplicationError,
  ClaimError,
  CoverageTransferError,
  ExecutionError,
  ResolutionError,
  type ClaimExternalAuthorization,
  type ClaimId,
  type ClaimListCriteria,
  type ClaimMutation,
  type ClaimRepository,
  type ClaimResolution,
  type ClaimSnapshot,
  type ClaimTransition,
  type CoverageReservation,
  type CoverageTransfer,
  type WarrantyClaim,
  type WarrantyExecution,
} from "@pazos-dev/warranty-core/internal";
import type { PoolClient } from "pg";

import type { PgSession } from "./pg-session.js";
import {
  claimFromRow,
  evidenceHistoryFromRow,
  type ClaimEvidenceRow,
  type ClaimRow,
  type ClaimTransitionRow,
} from "./claim-rows.js";
import {
  RESERVATION_COLUMNS,
  RESOLUTION_JOINS,
  RESOLUTION_ROW_COLUMNS,
  reservationFromRow,
  resolutionFromRows,
  resolutionsFromRows,
  type ClaimResolutionRow,
  type CoverageReservationRow,
} from "./resolution-rows.js";
import { EXECUTION_COLUMNS, executionFromRow, type ClaimExecutionRow } from "./execution-rows.js";
import {
  TRANSFER_COLUMNS,
  coverageTransferFromRow,
  type CoverageTransferRow,
} from "./coverage-transfer-rows.js";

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
const CLAIM_CURRENT_RESOLUTION_AGGREGATE =
  "coalesce((select jsonb_build_object(" +
  "'claim_id', r.claim_id, 'revision', r.revision, 'actor_id', r.actor_id, " +
  "'reason', r.reason, 'recorded_at', to_char(r.recorded_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'), " +
  "'claim_quantity', c.quantity, 'grant_subject_kind', g.subject_kind, " +
  "'lines', coalesce((select jsonb_agg(jsonb_build_object(" +
  "'line_id', l.line_id, 'kind', l.kind, 'quantity', l.quantity, 'effect', l.effect, " +
  "'description', l.description, 'notes', l.notes) " +
  'order by l.line_id collate "C") ' +
  "from warranty.claim_resolution_lines l " +
  "where l.company_id = r.company_id and l.claim_id = r.claim_id and l.revision = r.revision), '[]'::jsonb)) " +
  "from warranty.claim_resolutions p " +
  "join warranty.claim_resolution_revisions r " +
  "on r.company_id = p.company_id and r.claim_id = p.claim_id and r.revision = p.current_revision " +
  "join warranty.grants g on g.company_id = c.company_id and g.id = c.grant_id " +
  "where p.company_id = c.company_id and p.claim_id = c.id), null) as current_resolution_json";
const CLAIM_SNAPSHOT_AGGREGATES = `${CLAIM_AGGREGATES}, ${CLAIM_CURRENT_RESOLUTION_AGGREGATE}`;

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
    async findByIdWithResolution(id) {
      return session.withCompany(async (client) => {
        const snapshot = await findClaimSnapshotByIdWithClient(client, id);
        return snapshot;
      });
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
        const result = await listClaimRows<AggregatedClaimRow>(client, criteria, CLAIM_AGGREGATES);
        return result.map((row) =>
          claimFromRow(row, row.transitions_json ?? [], row.evidence_json ?? []),
        );
      });
    },
    async listWithResolution(criteria = {}) {
      return session.withCompany(async (client) => {
        const result = await listClaimRows<ClaimSnapshotRow>(
          client,
          criteria,
          CLAIM_SNAPSHOT_AGGREGATES,
        );
        return result.map(claimSnapshotFromRow);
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
    async insertResolutionRevision(revision) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.claim_resolution_revisions
               (company_id, claim_id, revision, line_count, actor_id, reason, recorded_at)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [
              companyId,
              revision.claimId.value,
              revision.revision,
              revision.lines.length,
              revision.actorId,
              revision.reason,
              revision.recordedAt.toISOString(),
            ],
          );
        } catch (error) {
          throw translateResolutionRevisionInsert(error, revision.claimId.value, revision.revision);
        }
        for (const line of revision.lines) {
          try {
            await client.query(
              `insert into warranty.claim_resolution_lines
                 (company_id, claim_id, revision, line_id, kind, quantity, effect, description,
                  notes)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                companyId,
                revision.claimId.value,
                revision.revision,
                line.lineId,
                line.kind,
                line.quantity.toDecimal(),
                line.effect,
                line.description ?? null,
                line.notes ?? null,
              ],
            );
          } catch (error) {
            throw translateResolutionLineInsert(
              error,
              revision.claimId.value,
              revision.revision,
              line.lineId,
            );
          }
        }
      });
    },
    async updateCurrentResolution(claimId, revision) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.claim_resolutions (company_id, claim_id, current_revision)
             values ($1, $2, $3)
             on conflict (company_id, claim_id) do update
               set current_revision = excluded.current_revision`,
            [companyId, claimId.value, revision],
          );
        } catch (error) {
          throw translateResolutionPointer(error, claimId.value, revision);
        }
      });
    },
    async currentResolutionRevision(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<{ readonly current_revision: number }>(
          `select current_revision from warranty.claim_resolutions
            where company_id = $1 and claim_id = $2`,
          [companyId, claimId.value],
        );
        return result.rows[0]?.current_revision ?? null;
      });
    },
    async findCurrentResolution(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<ClaimResolutionRow>(
          `select ${RESOLUTION_ROW_COLUMNS}
             from warranty.claim_resolutions p
             join warranty.claim_resolution_revisions r
               on r.company_id = p.company_id and r.claim_id = p.claim_id
              and r.revision = p.current_revision
             ${RESOLUTION_JOINS}
            where p.company_id = $1 and p.claim_id = $2
            order by l.line_id collate "C" asc`,
          [companyId, claimId.value],
        );
        return resolutionFromRows(result.rows);
      });
    },
    async listResolutionRevisions(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<ClaimResolutionRow>(
          `select ${RESOLUTION_ROW_COLUMNS}
             from warranty.claim_resolution_revisions r
             ${RESOLUTION_JOINS}
            where r.company_id = $1 and r.claim_id = $2
            order by r.revision asc, l.line_id collate "C" asc`,
          [companyId, claimId.value],
        );
        return resolutionsFromRows(result.rows);
      });
    },
    async finalizeReservation(claimId, revision, lineId, outcome, release) {
      return session.withCompany(async (client) => {
        const current = await client.query<CoverageReservationRow>(
          `select ${RESERVATION_COLUMNS} from warranty.grant_coverage_reservations
            where company_id = $1 and claim_id = $2 and revision = $3 and line_id = $4
            for update`,
          [companyId, claimId.value, revision, lineId],
        );
        const row = current.rows[0];
        if (row === undefined) return null;
        const reservation = reservationFromRow(row);
        const next =
          outcome === "consumed"
            ? reservation.consume(release.actorId, release.reason, release.at)
            : reservation.release(release.actorId, release.reason, release.at);
        const updated = await client.query<CoverageReservationRow>(
          `update warranty.grant_coverage_reservations
              set status = $5, released_at = $6, released_actor_id = $7, release_reason = $8
            where company_id = $1 and claim_id = $2 and revision = $3 and line_id = $4
              and status = 'active'
            returning ${RESERVATION_COLUMNS}`,
          [
            companyId,
            claimId.value,
            revision,
            lineId,
            next.status,
            release.at.toISOString(),
            release.actorId,
            release.reason,
          ],
        );
        const updatedRow = updated.rows[0];
        return updatedRow === undefined ? null : reservationFromRow(updatedRow);
      });
    },
    async releaseActiveReservations(claimId, release) {
      return session.withCompany(async (client) => {
        const active = await client.query<CoverageReservationRow>(
          `select ${RESERVATION_COLUMNS} from warranty.grant_coverage_reservations
            where company_id = $1 and claim_id = $2 and status = 'active'
            order by revision asc, line_id collate "C" asc
            for update`,
          [companyId, claimId.value],
        );
        for (const row of active.rows) {
          reservationFromRow(row).release(release.actorId, release.reason, release.at);
        }
        const result = await client.query<CoverageReservationRow>(
          `update warranty.grant_coverage_reservations
              set status = 'released', released_at = $3, released_actor_id = $4,
                  release_reason = $5
            where company_id = $1 and claim_id = $2 and status = 'active'
            returning ${RESERVATION_COLUMNS}`,
          [companyId, claimId.value, release.at.toISOString(), release.actorId, release.reason],
        );
        return result.rows
          .map(reservationFromRow)
          .toSorted((left, right) => compareReservations(left, right));
      });
    },
    async listActiveReservationsByGrant(grantId) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageReservationRow>(
          `select ${RESERVATION_COLUMNS} from warranty.grant_coverage_reservations
            where company_id = $1 and grant_id = $2 and status = 'active'
            order by claim_id collate "C" asc, revision asc, line_id collate "C" asc`,
          [companyId, grantId.value],
        );
        return result.rows.map(reservationFromRow);
      });
    },
    async listActiveReservationsByClaim(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageReservationRow>(
          `select ${RESERVATION_COLUMNS} from warranty.grant_coverage_reservations
            where company_id = $1 and claim_id = $2 and status = 'active'
            order by revision asc, line_id collate "C" asc`,
          [companyId, claimId.value],
        );
        return result.rows.map(reservationFromRow);
      });
    },
    async listReservationsByGrant(grantId) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageReservationRow>(
          `select ${RESERVATION_COLUMNS} from warranty.grant_coverage_reservations
            where company_id = $1 and grant_id = $2
            order by claim_id collate "C" asc, revision asc, line_id collate "C" asc`,
          [companyId, grantId.value],
        );
        return result.rows.map(reservationFromRow);
      });
    },
    async insertReservations(reservations) {
      await session.withCompany(async (client) => {
        for (const reservation of reservations) {
          try {
            await client.query(
              `insert into warranty.grant_coverage_reservations
                 (company_id, grant_id, claim_id, revision, line_id, quantity, executed_baseline,
                  status, created_at, released_at, released_actor_id, release_reason)
               values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
              [
                companyId,
                reservation.grantId.value,
                reservation.claimId.value,
                reservation.revision,
                reservation.lineId,
                reservation.quantity.toDecimal(),
                reservation.executedBaseline,
                reservation.status,
                reservation.createdAt.toISOString(),
                reservation.releasedAt?.toISOString() ?? null,
                reservation.releasedActorId ?? null,
                reservation.releaseReason ?? null,
              ],
            );
          } catch (error) {
            throw translateReservationInsert(error, reservation);
          }
        }
      });
    },
    async insertExecution(execution) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.claim_executions
               (company_id, id, grant_id, claim_id, revision, line_id, kind, effect, quantity,
                reference_source, reference_resource_type, reference_resource_id, occurred_at,
                recorded_at, actor_id, process)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
            executionInsertValues(companyId, execution),
          );
        } catch (error) {
          throw translateExecutionInsert(error, execution);
        }
      });
    },
    async findExecutionById(id) {
      return session.withCompany(async (client) => {
        const result = await client.query<ClaimExecutionRow>(
          `select ${EXECUTION_COLUMNS} from warranty.claim_executions
            where company_id = $1 and id = $2`,
          [companyId, id],
        );
        const row = result.rows[0];
        return row === undefined ? null : executionFromRow(row);
      });
    },
    async listExecutionsByClaim(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<ClaimExecutionRow>(
          `select ${EXECUTION_COLUMNS} from warranty.claim_executions
            where company_id = $1 and claim_id = $2
            order by recorded_at asc, id collate "C" asc`,
          [companyId, claimId.value],
        );
        return result.rows.map(executionFromRow);
      });
    },
    async listExecutionsByGrant(grantId) {
      return session.withCompany(async (client) => {
        const result = await client.query<ClaimExecutionRow>(
          `select ${EXECUTION_COLUMNS} from warranty.claim_executions
            where company_id = $1 and grant_id = $2
            order by recorded_at asc, id collate "C" asc`,
          [companyId, grantId.value],
        );
        return result.rows.map(executionFromRow);
      });
    },
    async insertCoverageTransfer(transfer) {
      await session.withCompany(async (client) => {
        try {
          await client.query(
            `insert into warranty.claim_coverage_transfers
               (company_id, id, source_grant_id, successor_grant_id, claim_id, revision, line_id,
                execution_id, quantity, occurred_at, recorded_at, continuity_policy,
                successor_starts_at, successor_ends_at, actor_id, reason, reference_source,
                reference_resource_type, reference_resource_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                     $17, $18, $19)`,
            coverageTransferInsertValues(companyId, transfer),
          );
        } catch (error) {
          throw translateCoverageTransferInsert(error, transfer);
        }
      });
    },
    async findCoverageTransferById(id) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageTransferRow>(
          `select ${TRANSFER_COLUMNS} from warranty.claim_coverage_transfers
            where company_id = $1 and id = $2`,
          [companyId, id],
        );
        const row = result.rows[0];
        return row === undefined ? null : coverageTransferFromRow(row);
      });
    },
    async listCoverageTransfersBySourceGrant(grantId) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageTransferRow>(
          `select ${TRANSFER_COLUMNS} from warranty.claim_coverage_transfers
            where company_id = $1 and source_grant_id = $2
            order by occurred_at asc, recorded_at asc, id collate "C" asc`,
          [companyId, grantId.value],
        );
        return result.rows.map(coverageTransferFromRow);
      });
    },
    async listCoverageTransfersByClaim(claimId) {
      return session.withCompany(async (client) => {
        const result = await client.query<CoverageTransferRow>(
          `select ${TRANSFER_COLUMNS} from warranty.claim_coverage_transfers
            where company_id = $1 and claim_id = $2
            order by occurred_at asc, recorded_at asc, id collate "C" asc`,
          [companyId, claimId.value],
        );
        return result.rows.map(coverageTransferFromRow);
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

interface CurrentResolutionLineJson {
  readonly line_id: string;
  readonly kind: string;
  readonly quantity: string;
  readonly effect: string;
  readonly description: string | null;
  readonly notes: string | null;
}

interface CurrentResolutionJson {
  readonly claim_id: string;
  readonly revision: number;
  readonly actor_id: string;
  readonly reason: string;
  readonly recorded_at: string;
  readonly claim_quantity: string;
  readonly grant_subject_kind: string;
  readonly lines: readonly CurrentResolutionLineJson[];
}

interface ClaimSnapshotRow extends AggregatedClaimRow {
  readonly current_resolution_json: CurrentResolutionJson | null;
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

async function findClaimSnapshotByIdWithClient(
  client: PoolClient,
  id: ClaimId,
): Promise<ClaimSnapshot | null> {
  const result = await client.query<ClaimSnapshotRow>(
    `select ${CLAIM_COLUMNS}, ${CLAIM_SNAPSHOT_AGGREGATES}
       from warranty.claims c
      where c.id = $1`,
    [id.value],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  return claimSnapshotFromRow(row);
}

function claimSnapshotFromRow(row: ClaimSnapshotRow): ClaimSnapshot {
  return {
    claim: claimFromRow(row, row.transitions_json ?? [], row.evidence_json ?? []),
    currentResolution: resolutionFromJson(row.current_resolution_json),
  };
}

function resolutionFromJson(value: CurrentResolutionJson | null): ClaimResolution | null {
  if (value === null) return null;
  return resolutionFromRows(
    value.lines.map((line) => ({
      claim_id: value.claim_id,
      revision: value.revision,
      actor_id: value.actor_id,
      reason: value.reason,
      recorded_at: value.recorded_at,
      claim_quantity: value.claim_quantity,
      grant_subject_kind: value.grant_subject_kind,
      line_id: line.line_id,
      kind: line.kind,
      quantity: line.quantity,
      effect: line.effect,
      description: line.description,
      notes: line.notes,
    })),
  );
}

async function listClaimRows<T extends AggregatedClaimRow>(
  client: PoolClient,
  criteria: ClaimListCriteria,
  aggregates: string,
): Promise<T[]> {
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
  const result = await client.query<T>(
    `select ${CLAIM_COLUMNS}, ${aggregates}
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
  if (mutation.kind === "resolutionRevised" || mutation.kind === "executionRecorded") {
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

function translateResolutionRevisionInsert(
  error: unknown,
  claimId: string,
  revision: number,
): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claim_resolution_revisions_pkey") {
    return ResolutionError.duplicateRevision(claimId, revision);
  }
  if (code === "23503" && constraint === "claim_resolution_revisions_claim_fk") {
    return ClaimApplicationError.claimNotFound(claimId);
  }
  return error;
}

function translateResolutionLineInsert(
  error: unknown,
  claimId: string,
  revision: number,
  lineId: string,
): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claim_resolution_lines_pkey") {
    return ResolutionError.duplicateLineId(lineId);
  }
  if (code === "23503" && constraint === "claim_resolution_lines_revision_fk") {
    return ResolutionError.invalidRevision(
      `claim ${claimId} has no resolution revision ${revision} for line ${lineId}`,
    );
  }
  return error;
}

function translateResolutionPointer(error: unknown, claimId: string, revision: number): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23503" && constraint === "claim_resolutions_claim_fk") {
    return ClaimApplicationError.claimNotFound(claimId);
  }
  if (code === "23503" && constraint === "claim_resolutions_revision_fk") {
    return ResolutionError.invalidRevision(
      `claim ${claimId} has no resolution revision ${revision}`,
    );
  }
  return error;
}

function executionInsertValues(companyId: string, execution: WarrantyExecution): unknown[] {
  return [
    companyId,
    execution.id,
    execution.grantId.value,
    execution.claimId.value,
    execution.revision,
    execution.lineId,
    execution.kind,
    execution.effect,
    execution.quantity.toDecimal(),
    execution.reference.source,
    execution.reference.resourceType,
    execution.reference.resourceId,
    execution.occurredAt.toISOString(),
    execution.recordedAt.toISOString(),
    execution.actorId ?? null,
    execution.process ?? null,
  ];
}

function translateExecutionInsert(error: unknown, execution: WarrantyExecution): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claim_executions_pkey") {
    return ExecutionError.duplicateId(execution.id);
  }
  if (code === "23505" && constraint === "claim_executions_reference_single_use_key") {
    return ExecutionError.referenceConflict(execution.reference.toJSON());
  }
  if (code === "23503" && constraint === "claim_executions_claim_fk") {
    return ClaimApplicationError.claimNotFound(execution.claimId.value);
  }
  if (code === "23503" && constraint === "claim_executions_grant_fk") {
    return ClaimApplicationError.grantNotFound(execution.grantId.value);
  }
  if (code === "23503" && constraint === "claim_executions_line_fk") {
    return ResolutionError.invalidLine(
      `execution line ${execution.lineId} was not found in the claim resolution revision`,
    );
  }
  return error;
}

function coverageTransferInsertValues(companyId: string, transfer: CoverageTransfer): unknown[] {
  return [
    companyId,
    transfer.id,
    transfer.sourceGrantId.value,
    transfer.successorGrantId.value,
    transfer.claimId.value,
    transfer.resolutionRevision,
    transfer.lineId,
    transfer.executionId,
    transfer.quantity.toDecimal(),
    transfer.occurredAt.toISOString(),
    transfer.recordedAt.toISOString(),
    transfer.continuityPolicy,
    transfer.successorStartsAt.toISOString(),
    transfer.successorEndsAt.toISOString(),
    transfer.actorId,
    transfer.reason ?? null,
    transfer.reference.source,
    transfer.reference.resourceType,
    transfer.reference.resourceId,
  ];
}

function translateCoverageTransferInsert(error: unknown, transfer: CoverageTransfer): unknown {
  const { code, constraint } = sqlError(error);
  if (code === "23505" && constraint === "claim_coverage_transfers_pkey") {
    return CoverageTransferError.duplicateTransfer(transfer.id);
  }
  if (code === "23505" && constraint === "claim_coverage_transfers_successor_key") {
    return CoverageTransferError.successorConflict(transfer.successorGrantId.value);
  }
  if (code === "23505" && constraint === "claim_coverage_transfers_execution_key") {
    return CoverageTransferError.executionConflict(transfer.executionId);
  }
  if (code === "23505" && constraint === "claim_coverage_transfers_reference_key") {
    return CoverageTransferError.referenceConflict(transfer.reference.toJSON());
  }
  if (code === "23503" && constraint === "claim_coverage_transfers_grant_fk") {
    return ClaimApplicationError.grantNotFound(transfer.sourceGrantId.value);
  }
  if (code === "23503" && constraint === "claim_coverage_transfers_successor_grant_fk") {
    return ClaimApplicationError.grantNotFound(transfer.successorGrantId.value);
  }
  if (code === "23503" && constraint === "claim_coverage_transfers_claim_fk") {
    return ClaimApplicationError.claimNotFound(transfer.claimId.value);
  }
  if (code === "23503" && constraint === "claim_coverage_transfers_execution_fk") {
    return ClaimApplicationError.coverageTransferExecutionNotFound(transfer.executionId);
  }
  if (code === "23503" && constraint === "claim_coverage_transfers_line_fk") {
    return ResolutionError.invalidLine(
      `transfer line ${transfer.lineId} was not found in the claim resolution revision`,
    );
  }
  return error;
}

function translateReservationInsert(error: unknown, reservation: CoverageReservation): unknown {
  const { code, constraint } = sqlError(error);
  if (
    code === "23505" &&
    (constraint === "grant_coverage_reservations_pkey" ||
      constraint === "grant_coverage_reservations_active_line_key")
  ) {
    return ClaimApplicationError.reservationConflict(
      reservation.claimId.value,
      reservation.revision,
      reservation.lineId,
    );
  }
  if (code === "23503" && constraint === "grant_coverage_reservations_claim_fk") {
    return ClaimApplicationError.claimNotFound(reservation.claimId.value);
  }
  if (code === "23503" && constraint === "grant_coverage_reservations_grant_fk") {
    return ClaimApplicationError.grantNotFound(reservation.grantId.value);
  }
  if (code === "23503" && constraint === "grant_coverage_reservations_line_fk") {
    return ResolutionError.invalidLine(
      `reservation line ${reservation.lineId} was not found in the claim resolution revision`,
    );
  }
  return error;
}

function compareReservations(left: CoverageReservation, right: CoverageReservation): number {
  if (left.claimId.value < right.claimId.value) return -1;
  if (left.claimId.value > right.claimId.value) return 1;
  if (left.revision !== right.revision) return left.revision - right.revision;
  if (left.lineId < right.lineId) return -1;
  if (left.lineId > right.lineId) return 1;
  return 0;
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
