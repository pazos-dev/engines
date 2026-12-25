import type { WarrantyGrant, WarrantyPolicySnapshot } from "../../domain/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";

export interface GrantFingerprintOptions {
  /** Incluye el id explicitamente suministrado por el llamador; los ids generados no cuentan. */
  readonly includeId?: boolean;
  /**
   * Formato legado de compatibilidad: las politicas se identificaban solo por policyId, version
   * y tracking, sin sus condiciones completas. Solo se usa para reconocer fingerprints ya
   * persistidos antes de incorporar las condiciones al fingerprint.
   */
  readonly legacySnapshot?: boolean;
}

/**
 * Fingerprint canonico de los datos semanticos de una garantia.
 * Excluye los datos de auditoria/reloj (recordedAt e id generado) y conserva la evidencia inicial
 * declarada y todas las condiciones relevantes del snapshot (sean de politica o custom).
 */
export function grantFingerprint(
  grant: WarrantyGrant,
  options: GrantFingerprintOptions = {},
): string {
  const occurredAt = grant.occurredAt;
  const startsAt = grant.startsAt;
  const endsAt = grant.endsAt;
  return sha256Hex(
    canonicalJson({
      ...(options.includeId === true ? { id: grant.id.value } : {}),
      ...(grant.actorId !== undefined ? { actorId: grant.actorId } : {}),
      origin: grant.origin,
      direction: grant.direction,
      counterpartyId: grant.counterpartyId.value,
      subject: {
        kind: grant.subject.kind,
        sellableId: grant.subject.sellableId.value,
        quantity: normalizeDecimal(grant.subject.quantity.toDecimal()),
        ...(grant.subject.unitId !== undefined ? { unitId: grant.subject.unitId.value } : {}),
        physicalReferences: grant.subject.physicalReferences.map((reference) => ({
          type: reference.type,
          value: reference.value,
        })),
      },
      snapshot: snapshotFingerprint(grant.snapshot, options.legacySnapshot === true),
      ...(grant.sourceFact !== undefined
        ? {
            sourceFact: {
              producer: grant.sourceFact.producer,
              factKind: grant.sourceFact.factKind,
              factId: grant.sourceFact.factId,
              sourceDocumentId: grant.sourceFact.sourceDocumentId ?? null,
              sourceLineId: grant.sourceFact.sourceLineId ?? null,
              unitId: grant.sourceFact.unitId?.value ?? null,
            },
          }
        : {}),
      ...(occurredAt !== undefined ? { occurredAt: occurredAt.toISOString() } : {}),
      ...(startsAt !== undefined ? { startsAt: startsAt.toISOString() } : {}),
      ...(endsAt !== undefined ? { endsAt: endsAt.toISOString() } : {}),
      ...(grant.reason !== undefined ? { reason: grant.reason } : {}),
      ...(grant.historicalState !== undefined ? { historicalState: grant.historicalState } : {}),
      historicalFactVerified: grant.historicalFactVerified,
      evidence: grant.evidence
        .map((evidence) => ({
          documentId: evidence.documentId,
          kind: evidence.kind,
          description: evidence.description ?? null,
        }))
        .toSorted((left, right) => compareText(left.documentId, right.documentId)),
    }),
  );
}

/**
 * Compatibilidad de deduplicacion durable: acepta el fingerprint nuevo o el formato legado de
 * snapshot de politica, tanto contra el fingerprint persistido del alta como contra el grant
 * existente cuando no hay fingerprint almacenado. La consistencia de condiciones de snapshot
 * se valida ademas contra el snapshot congelado almacenado antes de llegar aca.
 */
export function grantFingerprintMatchesExisting(
  storedFingerprint: string | null,
  existingGrant: WarrantyGrant,
  candidateGrant: WarrantyGrant,
  options: GrantFingerprintOptions = {},
): boolean {
  const candidateCurrent = grantFingerprint(candidateGrant, options);
  const candidateLegacy = grantFingerprint(candidateGrant, {
    ...options,
    legacySnapshot: true,
  });
  if (storedFingerprint !== null) {
    return storedFingerprint === candidateCurrent || storedFingerprint === candidateLegacy;
  }
  const existingCurrent = grantFingerprint(existingGrant, options);
  const existingLegacy = grantFingerprint(existingGrant, { ...options, legacySnapshot: true });
  return (
    existingCurrent === candidateCurrent ||
    existingCurrent === candidateLegacy ||
    existingLegacy === candidateCurrent ||
    existingLegacy === candidateLegacy
  );
}

function snapshotFingerprint(snapshot: WarrantyPolicySnapshot, legacySnapshot: boolean) {
  if (legacySnapshot && snapshot.policyId !== undefined) {
    return {
      source: "policy",
      policyId: snapshot.policyId.value,
      policyVersion: snapshot.policyVersion ?? null,
      tracking: snapshot.tracking,
    };
  }
  const identity =
    snapshot.policyId !== undefined
      ? {
          source: "policy",
          policyId: snapshot.policyId.value,
          policyVersion: snapshot.policyVersion ?? null,
        }
      : {
          source: "custom",
          customActorId: snapshot.customActorId ?? null,
          customReason: snapshot.customReason ?? null,
        };
  return {
    ...identity,
    schemaVersion: snapshot.schemaVersion,
    name: snapshot.name,
    description: snapshot.description ?? null,
    direction: snapshot.direction,
    startsOn: snapshot.startsOn,
    term: { length: snapshot.term.length, unit: snapshot.term.unit },
    coverage: {
      description: snapshot.coverage.description,
      inclusions: [...snapshot.coverage.inclusions],
      exclusions: [...snapshot.coverage.exclusions],
    },
    replacementPolicy: snapshot.replacementPolicy,
    tracking: snapshot.tracking,
  };
}

function normalizeDecimal(text: string): string {
  const dot = text.indexOf(".");
  if (dot < 0) return text;
  const integer = text.slice(0, dot);
  const fraction = text.slice(dot + 1).replace(/0+$/, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
