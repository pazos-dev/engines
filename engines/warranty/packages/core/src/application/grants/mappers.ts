import { Decimal } from "@pazos-dev/money";
import { GrantRules } from "../../domain/index.js";
import { compareUtf8 } from "../shared/pagination/cursor.js";
import type {
  CoverageReservation,
  DerivedGrantState,
  EvidenceReference,
  GrantLifecycle,
  WarrantyExecution,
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
  ReplacementProvenanceDto,
} from "./dto.js";
import type { GrantInvoiceSliceFact } from "./ports.js";
import {
  subtractDecimalFloorZero,
  sumOutstandingReservationsAt,
  sumTerminatedForGrantAt,
  sumTransferredForGrantAt,
} from "./coverage-balance.js";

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
    ...(grant.replacementProvenance !== undefined
      ? { replacementProvenance: provenanceToDto(grant) }
      : {}),
  };
}

function provenanceToDto(grant: WarrantyGrant): ReplacementProvenanceDto {
  const provenance = grant.replacementProvenance;
  if (provenance === undefined) {
    throw new Error("invariant: replacement provenance is required");
  }
  const reference = provenance.reference.toJSON();
  return {
    previousGrantId: provenance.previousGrantId.value,
    claimId: provenance.claimId.value,
    resolutionRevision: provenance.resolutionRevision,
    lineId: provenance.lineId,
    executionId: provenance.executionId,
    transferId: provenance.transferId,
    effectiveAt: provenance.effectiveAt.toISOString(),
    reference,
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
  return compareUtf8(left, right);
}

/** DTO de cobertura y vigencia derivadas en un instante explicito, con historial hasta ese instante. */
export function grantCoverageToDto(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  at: Date,
  slices: readonly GrantInvoiceSliceFact[] = [],
  reservations: readonly CoverageReservation[] = [],
  executions: readonly WarrantyExecution[] = [],
): GrantCoverageDto {
  const state = resolveCoverageState(grant, lifecycle, at, slices, executions);
  const atMs = at.getTime();
  const balance = effectiveBalance(grant, lifecycle, slices, atMs);
  const reserved = sumOutstandingReservationsAt(reservations, executions, at);
  const transferred = sumTransferredForGrantAt(grant.id, executions, at);
  const terminated = sumTerminatedForGrantAt(grant.id, executions, at);
  const available = subtractDecimalFloorZero(
    Decimal.fromDecimal(balance.available),
    reserved,
    transferred,
    terminated,
  );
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
      reserved: reserved.toDecimal(),
      transferred: transferred.toDecimal(),
      terminated: terminated.toDecimal(),
      available: available.toDecimal(),
    },
    ...(state.cancelledAt !== undefined ? { cancelledAt: state.cancelledAt.toISOString() } : {}),
    ...(state.cancellationReason !== undefined
      ? { cancellationReason: state.cancellationReason }
      : {}),
    ...(grant.replacementProvenance !== undefined
      ? { replacementProvenance: provenanceToDto(grant) }
      : {}),
    history: {
      activations,
      dateCorrections,
      ...(cancellation !== undefined ? { cancellation } : {}),
    },
  };
}

/**
 * Estado efectivo de cobertura: para garantias con `startsOn: invoice` y slices conocidos al
 * instante consultado deriva fechas y estado de los bloques individuales de cada factura;
 * cancelacion, anulacion historica, correcciones y el resto de los casos conservan la vigencia
 * del ciclo de vida.
 */
export function resolveCoverageState(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  at: Date,
  slices: readonly GrantInvoiceSliceFact[] = [],
  executions: readonly WarrantyExecution[] = [],
): DerivedGrantState {
  const base = deriveBaseCoverageState(grant, lifecycle, at, slices);
  if (executions.length === 0 || base.status !== "active") return base;
  const atMs = at.getTime();
  const activeCoverage = Decimal.fromDecimal(
    effectiveBalance(grant, lifecycle, slices, atMs).available,
  );
  const zero = Decimal.fromDecimal("0");
  if (activeCoverage.compare(zero) <= 0) return base;
  const transferred = sumTransferredForGrantAt(grant.id, executions, at);
  const terminated = sumTerminatedForGrantAt(grant.id, executions, at);
  const consumed = transferred.add(terminated);
  if (consumed.compare(activeCoverage) < 0) return base;
  return { ...base, status: transferred.compare(zero) > 0 ? "replaced" : "terminated" };
}

function deriveBaseCoverageState(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  at: Date,
  slices: readonly GrantInvoiceSliceFact[],
): DerivedGrantState {
  if (grant.origin === "replacement") {
    return deriveReplacementCoverageState(grant, lifecycle, at);
  }
  const base = GrantRules.deriveState(grant, lifecycle, at);
  if (grant.startsOn !== "invoice" || slices.length === 0) {
    return base;
  }
  if (base.status === "cancelled" || grant.historicalState !== undefined) return base;
  const atMs = at.getTime();
  const hasEffectiveCorrection = lifecycle.dateCorrections.some(
    (correction) => correction.recordedAt.getTime() <= atMs,
  );
  if (hasEffectiveCorrection) return base;
  const known = slices.filter((slice) => slice.recordedAt.getTime() <= atMs);
  if (known.length === 0) return base;

  const term = grant.snapshot.term;
  let earliestStart: Date | undefined;
  let latestEnd: Date | undefined;
  let nextStart: Date | undefined;
  let active = false;
  for (const slice of known) {
    const occurredAt = slice.occurredAt;
    const endsAt = term.endsAt(occurredAt);
    if (earliestStart === undefined || occurredAt.getTime() < earliestStart.getTime()) {
      earliestStart = occurredAt;
    }
    if (latestEnd === undefined || endsAt.getTime() > latestEnd.getTime()) {
      latestEnd = endsAt;
    }
    if (occurredAt.getTime() <= atMs && atMs < endsAt.getTime()) {
      active = true;
    }
    if (
      occurredAt.getTime() > atMs &&
      (nextStart === undefined || occurredAt.getTime() < nextStart.getTime())
    ) {
      nextStart = occurredAt;
    }
  }
  if (earliestStart === undefined || latestEnd === undefined) return base;
  if (atMs < earliestStart.getTime()) {
    return {
      status: "pending",
      pendingReason: `starts at ${earliestStart.toISOString()}`,
      startsAt: earliestStart,
      endsAt: latestEnd,
    };
  }
  if (active) {
    return { status: "active", startsAt: earliestStart, endsAt: latestEnd };
  }
  if (atMs >= latestEnd.getTime()) {
    return { status: "expired", startsAt: earliestStart, endsAt: latestEnd };
  }
  const pendingAt = nextStart ?? earliestStart;
  return {
    status: "pending",
    pendingReason: `starts at ${pendingAt.toISOString()}`,
    startsAt: earliestStart,
    endsAt: latestEnd,
  };
}

/**
 * Vigencia contractual corregida por el ciclo de vida mas el instante efectivo de transferencia:
 * la disponibilidad de una sucesora empieza en `max(startsAt corregido, effectiveAt)` y nunca
 * reporta cobertura antes de que la transferencia sea efectiva. Una ventana vacia o invertida
 * queda vencida sin cobertura disponible.
 */
function deriveReplacementCoverageState(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  at: Date,
): DerivedGrantState {
  const provenance = grant.replacementProvenance;
  if (provenance === undefined) {
    throw new Error("invariant: replacement grant requires replacement provenance");
  }
  const base = GrantRules.deriveState(grant, lifecycle, at);
  if (base.status === "cancelled") return base;
  if (grant.historicalState === "expired" && base.status === "expired") return base;
  const correctedStartsAt = base.startsAt;
  const correctedEndsAt = base.endsAt;
  if (correctedStartsAt === undefined || correctedEndsAt === undefined) return base;
  const effectiveStartMs = Math.max(correctedStartsAt.getTime(), provenance.effectiveAt.getTime());
  const effectiveEndMs = correctedEndsAt.getTime();
  const startsAt = new Date(effectiveStartMs);
  const endsAt = new Date(effectiveEndMs);
  if (effectiveEndMs <= effectiveStartMs) {
    return { status: "expired", startsAt, endsAt };
  }
  const atMs = at.getTime();
  if (atMs < effectiveStartMs) {
    const awaitingTransfer =
      provenance.effectiveAt.getTime() > correctedStartsAt.getTime() &&
      atMs < provenance.effectiveAt.getTime();
    return {
      status: "pending",
      pendingReason: awaitingTransfer
        ? `awaiting transfer effective at ${provenance.effectiveAt.toISOString()}`
        : `starts at ${startsAt.toISOString()}`,
      startsAt,
      endsAt,
    };
  }
  if (atMs < effectiveEndMs) {
    return { status: "active", startsAt, endsAt };
  }
  return { status: "expired", startsAt, endsAt };
}

function effectiveBalance(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  slices: readonly GrantInvoiceSliceFact[],
  atMs: number,
): { readonly granted: string; readonly pending: string; readonly available: string } {
  const granted = grant.subject.quantity.toDecimal();
  if (grant.origin === "replacement") {
    const state = deriveReplacementCoverageState(grant, lifecycle, new Date(atMs));
    return { granted, pending: "0", available: state.status === "active" ? granted : "0" };
  }
  if (grant.startsOn !== "invoice") {
    return { granted, pending: "0", available: granted };
  }
  const grantedDecimal = Decimal.fromDecimal(granted);
  const zero = Decimal.fromDecimal("0");
  const known = slices.filter((slice) => slice.recordedAt.getTime() <= atMs);
  const term = grant.snapshot.term;
  const correction = latestEffectiveCorrection(lifecycle, atMs);
  const correctedActive =
    correction === undefined
      ? undefined
      : atMs >= correction.newStartsAt.getTime() && atMs < correction.newEndsAt.getTime();
  if (grant.subject.kind === "unit") {
    const invoiced = known.filter(
      (slice) => slice.unitId !== undefined && slice.occurredAt.getTime() <= atMs,
    );
    const active =
      invoiced.length > 0 &&
      (correctedActive ?? invoiced.some((slice) => atMs < term.endsAt(slice.occurredAt).getTime()));
    const invoicedDecimal = invoiced.length > 0 ? grantedDecimal : zero;
    const activeDecimal = active ? grantedDecimal : zero;
    return {
      granted,
      pending: grantedDecimal.subtract(invoicedDecimal).toDecimal(),
      available: activeDecimal.toDecimal(),
    };
  }
  let invoicedDecimal = zero;
  let activeDecimal = zero;
  for (const slice of known) {
    if (slice.occurredAt.getTime() > atMs) continue;
    const amount =
      slice.quantity === undefined ? zero : Decimal.fromDecimal(slice.quantity.toDecimal());
    invoicedDecimal = invoicedDecimal.add(amount);
    const active = correctedActive ?? atMs < term.endsAt(slice.occurredAt).getTime();
    if (active) {
      activeDecimal = activeDecimal.add(amount);
    }
  }
  return {
    granted,
    pending: grantedDecimal.subtract(invoicedDecimal).toDecimal(),
    available: activeDecimal.toDecimal(),
  };
}

function latestEffectiveCorrection(
  lifecycle: GrantLifecycle,
  atMs: number,
): GrantLifecycle["dateCorrections"][number] | undefined {
  let latest: GrantLifecycle["dateCorrections"][number] | undefined;
  for (const correction of lifecycle.dateCorrections) {
    if (correction.recordedAt.getTime() > atMs) continue;
    if (latest === undefined || correction.recordedAt.getTime() >= latest.recordedAt.getTime()) {
      latest = correction;
    }
  }
  return latest;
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
