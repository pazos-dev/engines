import {
  ClaimId,
  ClaimResolution,
  CoverageReservation,
  GrantId,
  Quantity,
  ResolutionLine,
} from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface ClaimResolutionRow {
  readonly claim_id: string;
  readonly revision: number;
  readonly actor_id: string;
  readonly reason: string;
  readonly recorded_at: Date | string;
  readonly claim_quantity: string;
  readonly grant_subject_kind: string;
  readonly line_id: string;
  readonly kind: string;
  readonly quantity: string;
  readonly effect: string;
  readonly description: string | null;
  readonly notes: string | null;
}

export interface CoverageReservationRow {
  readonly grant_id: string;
  readonly claim_id: string;
  readonly revision: number;
  readonly line_id: string;
  readonly quantity: string;
  readonly executed_baseline: string;
  readonly status: string;
  readonly created_at: Date | string;
  readonly released_at: Date | string | null;
  readonly released_actor_id: string | null;
  readonly release_reason: string | null;
}

export const RESERVATION_COLUMNS =
  "grant_id, claim_id, revision, line_id, quantity, executed_baseline, status, created_at, " +
  "released_at, released_actor_id, release_reason";

export const RESOLUTION_ROW_COLUMNS =
  "r.claim_id, r.revision, r.actor_id, r.reason, r.recorded_at, c.quantity as claim_quantity, " +
  "g.subject_kind as grant_subject_kind, l.line_id, l.kind, l.quantity, l.effect, " +
  "l.description, l.notes";

export const RESOLUTION_JOINS =
  "join warranty.claims c on c.company_id = r.company_id and c.id = r.claim_id " +
  "join warranty.grants g on g.company_id = c.company_id and g.id = c.grant_id " +
  "join warranty.claim_resolution_lines l " +
  "on l.company_id = r.company_id and l.claim_id = r.claim_id and l.revision = r.revision";

export function resolutionFromRows(rows: readonly ClaimResolutionRow[]): ClaimResolution | null {
  const first = rows[0];
  if (first === undefined) return null;
  try {
    const lines = rows.map((row) =>
      ResolutionLine.create({
        lineId: row.line_id,
        kind: row.kind,
        quantity: row.quantity,
        effect: row.effect,
        ...(row.description !== null ? { description: row.description } : {}),
        ...(row.notes !== null ? { notes: row.notes } : {}),
      }),
    );
    return ClaimResolution.rehydrate({
      claimId: ClaimId.from(first.claim_id),
      revision: first.revision,
      lines,
      actorId: first.actor_id,
      reason: first.reason,
      recordedAt: first.recorded_at,
      claimQuantity: Quantity.fromDecimal(first.claim_quantity),
      unitSubject: first.grant_subject_kind === "unit",
    });
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(
      `could not rebuild claim resolution ${first.claim_id}:${first.revision}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}

export function resolutionsFromRows(
  rows: readonly ClaimResolutionRow[],
): readonly ClaimResolution[] {
  const grouped = new Map<number, ClaimResolutionRow[]>();
  for (const row of rows) {
    const bucket = grouped.get(row.revision);
    if (bucket === undefined) {
      grouped.set(row.revision, [row]);
    } else {
      bucket.push(row);
    }
  }
  const resolutions: ClaimResolution[] = [];
  for (const revision of [...grouped.keys()].toSorted((left, right) => left - right)) {
    const resolution = resolutionFromRows(grouped.get(revision) ?? []);
    if (resolution !== null) resolutions.push(resolution);
  }
  return resolutions;
}

export function reservationFromRow(row: CoverageReservationRow): CoverageReservation {
  try {
    return CoverageReservation.rehydrate({
      grantId: GrantId.from(row.grant_id),
      claimId: ClaimId.from(row.claim_id),
      revision: row.revision,
      lineId: row.line_id,
      quantity: Quantity.fromDecimal(row.quantity),
      executedBaseline: row.executed_baseline,
      status: row.status,
      createdAt: row.created_at,
      ...(row.released_at !== null ? { releasedAt: row.released_at } : {}),
      ...(row.released_actor_id !== null ? { releasedActorId: row.released_actor_id } : {}),
      ...(row.release_reason !== null ? { releaseReason: row.release_reason } : {}),
    });
  } catch (error) {
    throw WarrantyPostgresError.invalidRow(
      `could not rebuild coverage reservation ${row.claim_id}:${row.revision}:${row.line_id}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
}
