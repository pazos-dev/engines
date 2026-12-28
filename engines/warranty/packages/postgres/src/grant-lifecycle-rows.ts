import {
  GrantActivationFact,
  GrantCancellation,
  GrantDateCorrection,
  GrantId,
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface GrantActivationRow {
  readonly id: string;
  readonly grant_id: string;
  readonly trigger_kind: string;
  readonly starts_at: Date | string | null;
  readonly pending_reason: string | null;
  readonly fact_key: string;
  readonly actor_id: string | null;
  readonly reason: string | null;
  readonly recorded_at: Date | string;
}

export interface GrantDateCorrectionRow {
  readonly id: string;
  readonly grant_id: string;
  readonly previous_starts_at: Date | string | null;
  readonly previous_ends_at: Date | string | null;
  readonly new_starts_at: Date | string;
  readonly new_ends_at: Date | string;
  readonly actor_id: string;
  readonly reason: string;
  readonly fact_key: string;
  readonly recorded_at: Date | string;
}

export interface GrantCancellationRow {
  readonly id: string;
  readonly grant_id: string;
  readonly actor_id: string;
  readonly reason: string;
  readonly fact_key: string;
  readonly recorded_at: Date | string;
}

export function activationFromRow(row: GrantActivationRow): GrantActivationFact {
  try {
    return GrantActivationFact.create({
      id: row.id,
      grantId: GrantId.from(row.grant_id),
      trigger: row.trigger_kind,
      ...(row.starts_at !== null ? { startsAt: row.starts_at } : {}),
      ...(row.pending_reason !== null ? { pendingReason: row.pending_reason } : {}),
      factKey: row.fact_key,
      ...(row.actor_id !== null ? { actorId: row.actor_id } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      recordedAt: row.recorded_at,
    });
  } catch (error) {
    throw invalidRow("grant activation", row.id, error);
  }
}

export function correctionFromRow(row: GrantDateCorrectionRow): GrantDateCorrection {
  try {
    return GrantDateCorrection.create({
      id: row.id,
      grantId: GrantId.from(row.grant_id),
      ...(row.previous_starts_at !== null ? { previousStartsAt: row.previous_starts_at } : {}),
      ...(row.previous_ends_at !== null ? { previousEndsAt: row.previous_ends_at } : {}),
      newStartsAt: row.new_starts_at,
      newEndsAt: row.new_ends_at,
      actorId: row.actor_id,
      reason: row.reason,
      factKey: row.fact_key,
      recordedAt: row.recorded_at,
    });
  } catch (error) {
    throw invalidRow("grant date correction", row.id, error);
  }
}

export function cancellationFromRow(row: GrantCancellationRow): GrantCancellation {
  try {
    return GrantCancellation.create({
      id: row.id,
      grantId: GrantId.from(row.grant_id),
      actorId: row.actor_id,
      reason: row.reason,
      factKey: row.fact_key,
      recordedAt: row.recorded_at,
    });
  } catch (error) {
    throw invalidRow("grant cancellation", row.id, error);
  }
}

function invalidRow(label: string, id: string, error: unknown): WarrantyPostgresError {
  return WarrantyPostgresError.invalidRow(
    `could not rebuild ${label} ${id} from its row: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}
