import {
  CounterpartyId,
  EvidenceReference,
  GrantId,
  GrantSourceFact,
  PhysicalReference,
  Quantity,
  ReplacementProvenance,
  SellableId,
  UnitId,
  WarrantyGrant,
  WarrantyPolicySnapshot,
  WarrantySubject,
} from "@pazos-dev/warranty-core/internal";
import { WarrantyPostgresError } from "./errors.js";

export interface GrantRow {
  readonly id: string;
  readonly direction: string;
  readonly subject_kind: string;
  readonly sellable_id: string;
  readonly unit_id: string | null;
  readonly quantity: string;
  readonly physical_references: unknown;
  readonly counterparty_id: string;
  readonly snapshot: unknown;
  readonly origin: string;
  readonly starts_on: string;
  readonly recorded_at: Date | string;
  readonly occurred_at: Date | string | null;
  readonly starts_at: Date | string | null;
  readonly ends_at: Date | string | null;
  readonly producer: string | null;
  readonly fact_kind: string | null;
  readonly fact_id: string | null;
  readonly source_document_id: string | null;
  readonly source_line_id: string | null;
  readonly source_unit_id: string | null;
  readonly actor_id: string | null;
  readonly reason: string | null;
  readonly historical_state: string | null;
  readonly historical_fact_verified: boolean;
  readonly replacement_provenance: unknown;
}

export interface GrantEvidenceRow {
  readonly document_id: string;
  readonly kind: string;
  readonly description: string | null;
  readonly added_at: Date | string;
  readonly actor_id: string;
}

export function grantFromRow(
  row: GrantRow,
  evidenceRows: readonly GrantEvidenceRow[],
): WarrantyGrant {
  try {
    const sourceFact =
      row.producer === null
        ? undefined
        : GrantSourceFact.create({
            producer: row.producer,
            factKind: requireNullableText(row.fact_kind, "fact_kind"),
            factId: requireNullableText(row.fact_id, "fact_id"),
            ...(row.source_document_id !== null
              ? { sourceDocumentId: row.source_document_id }
              : {}),
            ...(row.source_line_id !== null ? { sourceLineId: row.source_line_id } : {}),
            ...(row.source_unit_id !== null ? { unitId: row.source_unit_id } : {}),
          });
    return WarrantyGrant.rehydrate({
      id: GrantId.from(row.id),
      direction: row.direction,
      subject: subjectFromRow(row),
      counterpartyId: CounterpartyId.from(row.counterparty_id),
      snapshot: WarrantyPolicySnapshot.fromJSON(row.snapshot),
      origin: row.origin,
      recordedAt: row.recorded_at,
      ...(row.occurred_at !== null ? { occurredAt: row.occurred_at } : {}),
      ...(row.starts_at !== null ? { startsAt: row.starts_at } : {}),
      ...(row.ends_at !== null ? { endsAt: row.ends_at } : {}),
      ...(sourceFact !== undefined ? { sourceFact } : {}),
      ...(row.actor_id !== null ? { actorId: row.actor_id } : {}),
      ...(row.reason !== null ? { reason: row.reason } : {}),
      ...(row.historical_state !== null ? { historicalState: row.historical_state } : {}),
      historicalFactVerified: row.historical_fact_verified,
      evidence: evidenceRows.map(grantEvidenceFromRow),
      ...(row.replacement_provenance !== null && row.replacement_provenance !== undefined
        ? { replacementProvenance: ReplacementProvenance.fromJSON(row.replacement_provenance) }
        : {}),
    });
  } catch (error) {
    throw invalidRow("grant", row.id, error);
  }
}

export function grantEvidenceFromRow(row: GrantEvidenceRow): EvidenceReference {
  try {
    return EvidenceReference.create({
      documentId: row.document_id,
      kind: row.kind,
      ...(row.description !== null ? { description: row.description } : {}),
      addedAt: row.added_at,
      actorId: row.actor_id,
    });
  } catch (error) {
    throw invalidRow("grant evidence", row.document_id, error);
  }
}

function subjectFromRow(row: GrantRow): WarrantySubject {
  const sellableId = SellableId.from(row.sellable_id);
  const physicalReferences = physicalReferencesFromRow(row.physical_references);
  if (row.subject_kind === "unit") {
    return WarrantySubject.unit({
      sellableId,
      unitId: UnitId.from(requireNullableText(row.unit_id, "unit_id")),
      physicalReferences,
    });
  }
  if (row.subject_kind === "quantity") {
    return WarrantySubject.quantity({
      sellableId,
      quantity: Quantity.fromDecimal(row.quantity),
      physicalReferences,
    });
  }
  throw new Error(`unsupported subject_kind ${row.subject_kind}`);
}

function physicalReferencesFromRow(value: unknown): readonly PhysicalReference[] {
  if (!Array.isArray(value)) {
    throw new Error("physical_references must be an array");
  }
  return value.map((item) => PhysicalReference.from(item));
}

function requireNullableText(value: string | null, field: string): string {
  if (value === null) {
    throw new Error(`${field} is required for this grant row`);
  }
  return value;
}

function invalidRow(label: string, id: string, error: unknown): WarrantyPostgresError {
  return WarrantyPostgresError.invalidRow(
    `could not rebuild ${label} ${id} from its row: ${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  );
}
