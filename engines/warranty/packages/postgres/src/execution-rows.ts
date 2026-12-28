import { ClaimId, GrantId, Quantity, WarrantyExecution } from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface ClaimExecutionRow {
  readonly id: string;
  readonly grant_id: string;
  readonly claim_id: string;
  readonly revision: number;
  readonly line_id: string;
  readonly kind: string;
  readonly effect: string;
  readonly quantity: string;
  readonly reference_source: string;
  readonly reference_resource_type: string;
  readonly reference_resource_id: string;
  readonly occurred_at: Date | string;
  readonly recorded_at: Date | string;
  readonly actor_id: string | null;
  readonly process: string | null;
}

export const EXECUTION_COLUMNS =
  "id, grant_id, claim_id, revision, line_id, kind, effect, quantity, reference_source, " +
  "reference_resource_type, reference_resource_id, occurred_at, recorded_at, actor_id, process";

export function executionFromRow(row: ClaimExecutionRow): WarrantyExecution {
  try {
    return WarrantyExecution.rehydrate({
      id: row.id,
      grantId: GrantId.from(row.grant_id),
      claimId: ClaimId.from(row.claim_id),
      revision: row.revision,
      lineId: row.line_id,
      kind: row.kind,
      effect: row.effect,
      quantity: Quantity.fromDecimal(row.quantity),
      reference: {
        source: row.reference_source,
        resourceType: row.reference_resource_type,
        resourceId: row.reference_resource_id,
      },
      occurredAt: row.occurred_at,
      recordedAt: row.recorded_at,
      ...(row.actor_id !== null ? { actorId: row.actor_id } : {}),
      ...(row.process !== null ? { process: row.process } : {}),
    });
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(
      `could not rebuild claim execution ${row.id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}
