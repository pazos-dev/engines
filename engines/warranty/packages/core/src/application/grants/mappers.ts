import { Decimal } from "@pazos-dev/money";
import { GrantRules } from "../../domain/index.js";
import type {
  EvidenceReference,
  GrantLifecycle,
  WarrantyGrant,
  WarrantyPolicySnapshot,
  WarrantySubject,
} from "../../domain/index.js";
import type {
  GrantActivationDto,
  GrantCancellationDto,
  GrantCoverageDto,
  GrantDateCorrectionDto,
  GrantDto,
  GrantEvidenceDto,
  GrantSnapshotDto,
  GrantSourceFactDto,
  GrantSubjectDto,
} from "./dto.js";
import type { GrantInvoiceSliceFact } from "./ports.js";

export function grantToDto(grant: WarrantyGrant): GrantDto {
  return {
    id: grant.id.value,
    direction: grant.direction,
    subject: subjectToDto(grant.subject),
    counterpartyId: grant.counterpartyId.value,
    snapshot: snapshotToDto(grant.snapshot),
    origin: grant.origin,
    recordedAt: grant.recordedAt.toISOString(),
    ...(grant.occurredAt !== undefined ? { occurredAt: grant.occurredAt.toISOString() } : {}),
    startsOn: grant.startsOn,
    ...(grant.startsAt !== undefined ? { startsAt: grant.startsAt.toISOString() } : {}),
    ...(grant.endsAt !== undefined ? { endsAt: grant.endsAt.toISOString() } : {}),
    ...(grant.sourceFact !== undefined ? { sourceFact: sourceFactToDto(grant.sourceFact) } : {}),
    ...(grant.actorId !== undefined ? { actorId: grant.actorId } : {}),
    ...(grant.reason !== undefined ? { reason: grant.reason } : {}),
    ...(grant.historicalState !== undefined ? { historicalState: grant.historicalState } : {}),
    historicalFactVerified: grant.historicalFactVerified,
    evidence: grant.evidence
      .map(evidenceToDto)
      .toSorted((left, right) => compareText(left.documentId, right.documentId)),
  };
}

function subjectToDto(subject: WarrantySubject): GrantSubjectDto {
  return {
    kind: subject.kind,
    sellableId: subject.sellableId.value,
    quantity: subject.quantity.toDecimal(),
    ...(subject.unitId !== undefined ? { unitId: subject.unitId.value } : {}),
    physicalReferences: subject.physicalReferences.map((reference) => reference.toJSON()),
  };
}

function snapshotToDto(snapshot: WarrantyPolicySnapshot): GrantSnapshotDto {
  return {
    ...(snapshot.policyId !== undefined ? { policyId: snapshot.policyId.value } : {}),
    ...(snapshot.policyVersion !== undefined ? { policyVersion: snapshot.policyVersion } : {}),
    schemaVersion: snapshot.schemaVersion,
    name: snapshot.name,
    ...(snapshot.description !== undefined ? { description: snapshot.description } : {}),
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
    ...(snapshot.customActorId !== undefined ? { customActorId: snapshot.customActorId } : {}),
    ...(snapshot.customReason !== undefined ? { customReason: snapshot.customReason } : {}),
  };
}

function sourceFactToDto(sourceFact: NonNullable<WarrantyGrant["sourceFact"]>): GrantSourceFactDto {
  return {
    producer: sourceFact.producer,
    factKind: sourceFact.factKind,
    factId: sourceFact.factId,
    ...(sourceFact.sourceDocumentId !== undefined
      ? { sourceDocumentId: sourceFact.sourceDocumentId }
      : {}),
    ...(sourceFact.sourceLineId !== undefined ? { sourceLineId: sourceFact.sourceLineId } : {}),
    ...(sourceFact.unitId !== undefined ? { unitId: sourceFact.unitId.value } : {}),
  };
}

function evidenceToDto(evidence: EvidenceReference): GrantEvidenceDto {
  return {
    documentId: evidence.documentId,
    kind: evidence.kind,
    ...(evidence.description !== undefined ? { description: evidence.description } : {}),
    addedAt: evidence.addedAt.toISOString(),
    actorId: evidence.actorId,
  };
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** DTO de cobertura y vigencia derivadas en un instante explicito, con historial hasta ese instante. */
export function grantCoverageToDto(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  at: Date,
  slices: readonly GrantInvoiceSliceFact[] = [],
): GrantCoverageDto {
  const state = GrantRules.deriveState(grant, lifecycle, at);
  const atMs = at.getTime();
  const balance = effectiveBalance(grant, slices, atMs);
  const activations = lifecycle.activations
    .filter((fact) => fact.recordedAt.getTime() <= atMs)
    .toSorted((left, right) => compareFacts(left.recordedAt, left.id, right.recordedAt, right.id))
    .map(activationToDto);
  const dateCorrections = lifecycle.dateCorrections
    .filter((correction) => correction.recordedAt.getTime() <= atMs)
    .toSorted((left, right) => compareFacts(left.recordedAt, left.id, right.recordedAt, right.id))
    .map(correctionToDto);
  const cancellation =
    lifecycle.cancellation !== null && lifecycle.cancellation.recordedAt.getTime() <= atMs
      ? cancellationToDto(lifecycle.cancellation)
      : undefined;
  return {
    grantId: grant.id.value,
    direction: grant.direction,
    subject: subjectToDto(grant.subject),
    counterpartyId: grant.counterpartyId.value,
    origin: grant.origin,
    ...(grant.sourceFact !== undefined ? { sourceFact: sourceFactToDto(grant.sourceFact) } : {}),
    startsOn: grant.startsOn,
    status: state.status,
    ...(state.pendingReason !== undefined ? { pendingReason: state.pendingReason } : {}),
    ...(state.startsAt !== undefined ? { startsAt: state.startsAt.toISOString() } : {}),
    ...(state.endsAt !== undefined ? { endsAt: state.endsAt.toISOString() } : {}),
    at: at.toISOString(),
    balance: {
      granted: balance.granted,
      pending: balance.pending,
      reserved: "0",
      transferred: "0",
      terminated: "0",
      available: balance.available,
    },
    ...(state.cancelledAt !== undefined ? { cancelledAt: state.cancelledAt.toISOString() } : {}),
    ...(state.cancellationReason !== undefined
      ? { cancellationReason: state.cancellationReason }
      : {}),
    history: {
      activations,
      dateCorrections,
      ...(cancellation !== undefined ? { cancellation } : {}),
    },
  };
}

function effectiveBalance(
  grant: WarrantyGrant,
  slices: readonly GrantInvoiceSliceFact[],
  atMs: number,
): { readonly granted: string; readonly pending: string; readonly available: string } {
  const granted = grant.subject.quantity.toDecimal();
  if (grant.startsOn !== "invoice" || slices.length === 0) {
    return { granted, pending: "0", available: granted };
  }
  const eligible = slices.filter(
    (slice) => slice.occurredAt.getTime() <= atMs && slice.recordedAt.getTime() <= atMs,
  );
  const grantedDecimal = Decimal.fromDecimal(granted);
  let activeDecimal: Decimal;
  if (grant.subject.kind === "quantity") {
    activeDecimal = eligible.reduce((total, slice) => {
      if (slice.quantity === undefined) return total;
      return total.add(Decimal.fromDecimal(slice.quantity.toDecimal()));
    }, Decimal.fromDecimal("0"));
  } else {
    activeDecimal = eligible.some((slice) => slice.unitId !== undefined)
      ? grantedDecimal
      : Decimal.fromDecimal("0");
  }
  return {
    granted,
    pending: grantedDecimal.subtract(activeDecimal).toDecimal(),
    available: activeDecimal.toDecimal(),
  };
}

function activationToDto(fact: GrantLifecycle["activations"][number]): GrantActivationDto {
  const startsAt = fact.startsAt;
  return {
    id: fact.id,
    trigger: fact.trigger,
    ...(startsAt !== undefined ? { startsAt: startsAt.toISOString() } : {}),
    ...(fact.pendingReason !== undefined ? { pendingReason: fact.pendingReason } : {}),
    factKey: fact.factKey,
    ...(fact.actorId !== undefined ? { actorId: fact.actorId } : {}),
    ...(fact.reason !== undefined ? { reason: fact.reason } : {}),
    recordedAt: fact.recordedAt.toISOString(),
  };
}

function correctionToDto(
  correction: GrantLifecycle["dateCorrections"][number],
): GrantDateCorrectionDto {
  const previousStartsAt = correction.previousStartsAt;
  const previousEndsAt = correction.previousEndsAt;
  return {
    id: correction.id,
    ...(previousStartsAt !== undefined ? { previousStartsAt: previousStartsAt.toISOString() } : {}),
    ...(previousEndsAt !== undefined ? { previousEndsAt: previousEndsAt.toISOString() } : {}),
    newStartsAt: correction.newStartsAt.toISOString(),
    newEndsAt: correction.newEndsAt.toISOString(),
    actorId: correction.actorId,
    reason: correction.reason,
    factKey: correction.factKey,
    recordedAt: correction.recordedAt.toISOString(),
  };
}

function cancellationToDto(
  cancellation: NonNullable<GrantLifecycle["cancellation"]>,
): GrantCancellationDto {
  return {
    id: cancellation.id,
    actorId: cancellation.actorId,
    reason: cancellation.reason,
    factKey: cancellation.factKey,
    recordedAt: cancellation.recordedAt.toISOString(),
  };
}

function compareFacts(
  leftRecordedAt: Date,
  leftId: string,
  rightRecordedAt: Date,
  rightId: string,
): number {
  const difference = leftRecordedAt.getTime() - rightRecordedAt.getTime();
  if (difference !== 0) return difference;
  return compareText(leftId, rightId);
}
