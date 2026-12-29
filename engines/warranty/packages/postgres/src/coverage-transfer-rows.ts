import { ClaimId, CoverageTransfer, GrantId, Quantity } from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface CoverageTransferRow {
  readonly id: string;
  readonly source_grant_id: string;
  readonly successor_grant_id: string;
  readonly claim_id: string;
  readonly revision: number;
  readonly line_id: string;
  readonly execution_id: string;
  readonly quantity: string;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
  readonly continuity_policy: string;
  readonly successor_starts_at: Date | string;
  readonly successor_ends_at: Date | string;
  readonly actor_id: string;
  readonly reason: string | null;
  readonly reference_source: string;
  readonly reference_resource_type: string;
  readonly reference_resource_id: string;
}

export const TRANSFER_COLUMNS =
  "id, source_grant_id, successor_grant_id, claim_id, revision, line_id, execution_id, " +
  "quantity, occurred_at, recorded_at, continuity_policy, successor_starts_at, " +
  "successor_ends_at, actor_id, reason, reference_source, reference_resource_type, " +
  "reference_resource_id";

export function coverageTransferFromRow(row: CoverageTransferRow): CoverageTransfer {
  try {
    return CoverageTransfer.rehydrate({
      id: row.id,
      sourceGrantId: GrantId.from(row.source_grant_id),
      successorGrantId: GrantId.from(row.successor_grant_id),
      claimId: ClaimId.from(row.claim_id),
      resolutionRevision: row.revision,
      lineId: row.line_id,
      executionId: row.execution_id,
      quantity: Quantity.fromDecimal(row.quantity),
      occurredAt: row.occurred_at,
      recordedAt: row.recorded_at,
      continuityPolicy: row.continuity_policy,
      successorStartsAt: row.successor_starts_at,
      successorEndsAt: row.successor_ends_at,
      actorId: row.actor_id,
      ...(row.reason !== null ? { reason: row.reason } : {}),
      reference: {
        source: row.reference_source,
        resourceType: row.reference_resource_type,
        resourceId: row.reference_resource_id,
      },
    });
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(
      `could not rebuild coverage transfer ${row.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}
