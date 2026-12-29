import {
  ClaimExternalAuthorization,
  ClaimId,
  ClaimTransition,
  CounterpartyId,
  EvidenceReference,
  GrantId,
  Quantity,
  WarrantyClaim,
} from "@pazos-dev/warranty-core/internal";
import type { ClaimEvidenceHistoryEntry } from "@pazos-dev/warranty-core/internal";

import { WarrantyPostgresError } from "./errors.js";

export interface ClaimRow {
  readonly id: string;
  readonly grant_id: string;
  readonly counterparty_id: string;
  readonly quantity: string;
  readonly description: string;
  readonly status: string;
  readonly actor_id: string;
  readonly opened_at: Date | string;
  readonly closed_at: Date | string | null;
  readonly version: number;
  readonly related_claim_id: string | null;
  readonly authorization_reference: string | null;
  readonly authorization_reason: string | null;
  readonly authorization_evidence_document_id: string | null;
}

export interface ClaimTransitionRow {
  readonly claim_id: string;
  readonly version: number;
  readonly previous_status: string;
  readonly new_status: string;
  readonly recorded_at: Date | string;
  readonly actor_id: string;
  readonly reason: string | null;
  readonly authorization_reference: string | null;
  readonly authorization_reason: string | null;
  readonly authorization_evidence_document_id: string | null;
}

export interface ClaimEvidenceRow {
  readonly claim_id: string;
  readonly document_id: string;
  readonly kind: string;
  readonly description: string | null;
  readonly added_at: Date | string;
  readonly actor_id: string;
  readonly removed_at: Date | string | null;
  readonly removed_actor_id: string | null;
  readonly removal_reason: string | null;
}

export function claimFromRow(
  row: ClaimRow,
  transitionRows: readonly ClaimTransitionRow[],
  evidenceRows: readonly ClaimEvidenceRow[],
): WarrantyClaim {
  try {
    const authorization = claimAuthorizationFromRow(row);
    const relatedClaimId =
      row.related_claim_id === null ? undefined : ClaimId.from(row.related_claim_id);
    return WarrantyClaim.rehydrate({
      id: ClaimId.from(row.id),
      grantId: GrantId.from(row.grant_id),
      counterpartyId: CounterpartyId.from(row.counterparty_id),
      quantity: Quantity.fromDecimal(row.quantity),
      description: row.description,
      evidence: evidenceRows
        .filter((evidence) => evidence.removed_at === null)
        .map(evidenceFromRow),
      status: row.status,
      actorId: row.actor_id,
      openedAt: row.opened_at,
      ...(row.closed_at !== null ? { closedAt: row.closed_at } : {}),
      version: row.version,
      history: transitionRows.map(transitionFromRow),
      ...(relatedClaimId !== undefined ? { relatedClaimId } : {}),
      ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
    });
  } catch (error) {
    throw invalidRow("claim", row.id, error);
  }
}

export function evidenceFromRow(row: ClaimEvidenceRow): EvidenceReference {
  try {
    return EvidenceReference.create({
      documentId: row.document_id,
      kind: row.kind,
      ...(row.description !== null ? { description: row.description } : {}),
      addedAt: row.added_at,
      actorId: row.actor_id,
    });
  } catch (error) {
    throw invalidRow("claim evidence", row.document_id, error);
  }
}

export function evidenceHistoryFromRow(row: ClaimEvidenceRow): ClaimEvidenceHistoryEntry {
  const evidence = evidenceFromRow(row);
  if (row.removed_at === null) {
    return { evidence };
  }
  return {
    evidence,
    removedAt: new Date(row.removed_at),
    removedActorId: requireNullableText(row.removed_actor_id, "removed_actor_id"),
    removalReason: requireNullableText(row.removal_reason, "removal_reason"),
  };
}

export function transitionFromRow(row: ClaimTransitionRow): ClaimTransition {
  try {
    const authorization = transitionAuthorizationFromRow(row);
    return ClaimTransition.create({
      previousStatus: row.previous_status,
      newStatus: row.new_status,
      at: row.recorded_at,
      actorId: row.actor_id,
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
    });
  } catch (error) {
    throw invalidRow("claim transition", `${row.claim_id}:${row.version}`, error);
  }
}

function claimAuthorizationFromRow(row: ClaimRow): ClaimExternalAuthorization | undefined {
  if (row.authorization_reference === null) return undefined;
  return ClaimExternalAuthorization.create({
    reference: row.authorization_reference,
    reason: requireNullableText(row.authorization_reason, "authorization_reason"),
    evidenceDocumentId: requireNullableText(
      row.authorization_evidence_document_id,
      "authorization_evidence_document_id",
    ),
  });
}

function transitionAuthorizationFromRow(
  row: ClaimTransitionRow,
): ClaimExternalAuthorization | undefined {
  if (row.authorization_reference === null) return undefined;
  return ClaimExternalAuthorization.create({
    reference: row.authorization_reference,
    reason: requireNullableText(row.authorization_reason, "authorization_reason"),
    evidenceDocumentId: requireNullableText(
      row.authorization_evidence_document_id,
      "authorization_evidence_document_id",
    ),
  });
}

function requireNullableText(value: string | null, field: string): string {
  if (value === null) {
    throw new Error(`${field} is required for this claim row`);
  }
  return value;
}

function invalidRow(label: string, id: string, error: unknown): WarrantyPostgresError {
  return WarrantyPostgresError.invalidRow(
    `could not rebuild ${label} ${id} from its row: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}
