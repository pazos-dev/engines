import { Decimal } from "@pazos-dev/money";
import { Term } from "../../domain/shared/value-objects/term.js";
import type { PolicyStartsOn } from "../../domain/policies/rules.js";
import type { ReplacementPolicy } from "../../domain/policies/rules.js";
import type { EvidenceKind } from "../../domain/evidence/rules.js";
import type { GrantOrigin, GrantStatus, HistoricalGrantState } from "../../domain/grants/rules.js";
import type { Direction } from "../../domain/shared/value-objects/direction.js";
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
} from "../grants/dto.js";
import type { CoverageBalanceDto } from "../grants/dto.js";
import { compareUtf8 } from "../shared/pagination/cursor.js";

const ZERO = Decimal.fromDecimal("0");

export interface ProjectedEvidence {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt: Date;
  readonly actorId: string;
}

export interface ProjectedProvenance {
  readonly previousGrantId: string;
  readonly claimId: string;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly transferId: string;
  readonly effectiveAt: Date;
  readonly reference: {
    readonly source: string;
    readonly resourceType: string;
    readonly resourceId: string;
  };
}

/** Proyeccion plana de una garantia, sin rehidratar el agregado de dominio. */
export interface GrantProjection {
  readonly id: string;
  readonly direction: Direction;
  readonly subject: GrantSubjectDto;
  readonly counterpartyId: string;
  readonly snapshot: GrantSnapshotDto;
  readonly origin: GrantOrigin;
  readonly recordedAt: Date;
  readonly occurredAt?: Date;
  readonly startsAt?: Date;
  readonly endsAt?: Date;
  readonly startsOn: PolicyStartsOn;
  readonly sourceFact?: GrantSourceFactDto;
  readonly actorId?: string;
  readonly reason?: string;
  readonly historicalState?: HistoricalGrantState;
  readonly historicalFactVerified: boolean;
  readonly evidence: readonly ProjectedEvidence[];
  readonly replacementProvenance?: ProjectedProvenance;
}

export interface ProjectedActivation {
  readonly id: string;
  readonly trigger: PolicyStartsOn;
  readonly startsAt?: Date;
  readonly pendingReason?: string;
  readonly factKey: string;
  readonly actorId?: string;
  readonly reason?: string;
  readonly recordedAt: Date;
}

export interface ProjectedCorrection {
  readonly id: string;
  readonly previousStartsAt?: Date;
  readonly previousEndsAt?: Date;
  readonly newStartsAt: Date;
  readonly newEndsAt: Date;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly recordedAt: Date;
}

export interface ProjectedCancellation {
  readonly id: string;
  readonly actorId: string;
  readonly reason: string;
  readonly factKey: string;
  readonly recordedAt: Date;
}

export interface GrantLifecycleProjection {
  readonly activations: readonly ProjectedActivation[];
  readonly dateCorrections: readonly ProjectedCorrection[];
  readonly cancellation: ProjectedCancellation | null;
}

export interface ProjectedSlice {
  readonly factId: string;
  readonly quantity?: string;
  readonly unitId?: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export interface ProjectedReservation {
  readonly claimId: string;
  readonly revision: number;
  readonly lineId: string;
  readonly quantity: string;
  readonly executedBaseline: string;
  readonly status: "active" | "released" | "consumed";
  readonly createdAt: Date;
  readonly releasedAt?: Date;
}

export interface ProjectedExecution {
  readonly grantId: string;
  readonly claimId: string;
  readonly lineId: string;
  readonly effect: "preserve" | "transfer" | "terminate";
  readonly quantity: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

interface ProjectedCoverageState {
  readonly status: GrantStatus;
  readonly pendingReason?: string;
  readonly startsAt?: Date;
  readonly endsAt?: Date;
  readonly cancelledAt?: Date;
  readonly cancellationReason?: string;
}

export function projectEvidence(evidence: ProjectedEvidence): GrantEvidenceDto {
  return {
    documentId: evidence.documentId,
    kind: evidence.kind,
    ...(evidence.description !== undefined ? { description: evidence.description } : {}),
    addedAt: evidence.addedAt.toISOString(),
    actorId: evidence.actorId,
  };
}

export function projectSubject(subject: GrantSubjectDto): GrantSubjectDto {
  return {
    kind: subject.kind,
    sellableId: subject.sellableId,
    quantity: subject.quantity,
    ...(subject.unitId !== undefined ? { unitId: subject.unitId } : {}),
    physicalReferences: subject.physicalReferences.map((reference) => ({
      type: reference.type,
      value: reference.value,
    })),
  };
}

export function projectSnapshot(snapshot: GrantSnapshotDto): GrantSnapshotDto {
  return {
    ...(snapshot.policyId !== undefined ? { policyId: snapshot.policyId } : {}),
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

export function projectSourceFact(sourceFact: GrantSourceFactDto): GrantSourceFactDto {
  return {
    producer: sourceFact.producer,
    factKind: sourceFact.factKind,
    factId: sourceFact.factId,
    ...(sourceFact.sourceDocumentId !== undefined
      ? { sourceDocumentId: sourceFact.sourceDocumentId }
      : {}),
    ...(sourceFact.sourceLineId !== undefined ? { sourceLineId: sourceFact.sourceLineId } : {}),
    ...(sourceFact.unitId !== undefined ? { unitId: sourceFact.unitId } : {}),
  };
}

export function projectProvenance(provenance: ProjectedProvenance): ReplacementProvenanceDto {
  return {
    previousGrantId: provenance.previousGrantId,
    claimId: provenance.claimId,
    resolutionRevision: provenance.resolutionRevision,
    lineId: provenance.lineId,
    executionId: provenance.executionId,
    transferId: provenance.transferId,
    effectiveAt: provenance.effectiveAt.toISOString(),
    reference: {
      source: provenance.reference.source,
      resourceType: provenance.reference.resourceType,
      resourceId: provenance.reference.resourceId,
    },
  };
}

export function projectGrantDto(grant: GrantProjection): GrantDto {
  return {
    id: grant.id,
    direction: grant.direction,
    subject: projectSubject(grant.subject),
    counterpartyId: grant.counterpartyId,
    snapshot: projectSnapshot(grant.snapshot),
    origin: grant.origin,
    recordedAt: grant.recordedAt.toISOString(),
    ...(grant.occurredAt !== undefined ? { occurredAt: grant.occurredAt.toISOString() } : {}),
    startsOn: grant.startsOn,
    ...(grant.startsAt !== undefined ? { startsAt: grant.startsAt.toISOString() } : {}),
    ...(grant.endsAt !== undefined ? { endsAt: grant.endsAt.toISOString() } : {}),
    ...(grant.sourceFact !== undefined ? { sourceFact: projectSourceFact(grant.sourceFact) } : {}),
    ...(grant.actorId !== undefined ? { actorId: grant.actorId } : {}),
    ...(grant.reason !== undefined ? { reason: grant.reason } : {}),
    ...(grant.historicalState !== undefined ? { historicalState: grant.historicalState } : {}),
    historicalFactVerified: grant.historicalFactVerified,
    evidence: [...grant.evidence]
      .map(projectEvidence)
      .toSorted((left, right) => compareText(left.documentId, right.documentId)),
    ...(grant.replacementProvenance !== undefined
      ? { replacementProvenance: projectProvenance(grant.replacementProvenance) }
      : {}),
  };
}

export function latestLifecycleInstant(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  slices: readonly ProjectedSlice[] = [],
  executions: readonly ProjectedExecution[] = [],
): Date {
  let max = grant.recordedAt.getTime();
  for (const fact of lifecycle.activations) {
    max = Math.max(max, fact.recordedAt.getTime());
  }
  for (const correction of lifecycle.dateCorrections) {
    max = Math.max(max, correction.recordedAt.getTime());
  }
  if (lifecycle.cancellation !== null) {
    max = Math.max(max, lifecycle.cancellation.recordedAt.getTime());
  }
  for (const slice of slices) {
    max = Math.max(max, slice.recordedAt.getTime());
  }
  for (const execution of executions) {
    max = Math.max(max, execution.recordedAt.getTime());
  }
  return new Date(max);
}

export function resolveProjectedCoverageState(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  at: Date,
  slices: readonly ProjectedSlice[] = [],
  executions: readonly ProjectedExecution[] = [],
): ProjectedCoverageState {
  const base = deriveBaseState(grant, lifecycle, at, slices);
  if (executions.length === 0 || base.status !== "active") return base;
  const atMs = at.getTime();
  const activeCoverage = Decimal.fromDecimal(
    effectiveBalance(grant, lifecycle, slices, atMs).available,
  );
  if (activeCoverage.compare(ZERO) <= 0) return base;
  const transferred = sumExecutions(grant.id, executions, "transfer", at);
  const terminated = sumExecutions(grant.id, executions, "terminate", at);
  const consumed = transferred.add(terminated);
  if (consumed.compare(activeCoverage) < 0) return base;
  return { ...base, status: transferred.compare(ZERO) > 0 ? "replaced" : "terminated" };
}

export function projectGrantCoverageDto(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  at: Date,
  slices: readonly ProjectedSlice[] = [],
  reservations: readonly ProjectedReservation[] = [],
  executions: readonly ProjectedExecution[] = [],
): GrantCoverageDto {
  const state = resolveProjectedCoverageState(grant, lifecycle, at, slices, executions);
  const atMs = at.getTime();
  const balance = effectiveBalance(grant, lifecycle, slices, atMs);
  const reserved = sumOutstandingReservations(reservations, executions, at);
  const transferred = sumExecutions(grant.id, executions, "transfer", at);
  const terminated = sumExecutions(grant.id, executions, "terminate", at);
  const available = subtractDecimalFloorZero(
    Decimal.fromDecimal(balance.available),
    reserved,
    transferred,
    terminated,
  );
  const activations = lifecycle.activations
    .filter((fact) => fact.recordedAt.getTime() <= atMs)
    .toSorted((left, right) => compareFacts(left.recordedAt, left.id, right.recordedAt, right.id))
    .map(projectActivation);
  const dateCorrections = lifecycle.dateCorrections
    .filter((correction) => correction.recordedAt.getTime() <= atMs)
    .toSorted((left, right) => compareFacts(left.recordedAt, left.id, right.recordedAt, right.id))
    .map(projectCorrection);
  const cancellation =
    lifecycle.cancellation !== null && lifecycle.cancellation.recordedAt.getTime() <= atMs
      ? projectCancellation(lifecycle.cancellation)
      : undefined;
  return {
    grantId: grant.id,
    direction: grant.direction,
    subject: projectSubject(grant.subject),
    counterpartyId: grant.counterpartyId,
    origin: grant.origin,
    ...(grant.sourceFact !== undefined ? { sourceFact: projectSourceFact(grant.sourceFact) } : {}),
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
      ? { replacementProvenance: projectProvenance(grant.replacementProvenance) }
      : {}),
    history: {
      activations,
      dateCorrections,
      ...(cancellation !== undefined ? { cancellation } : {}),
    },
  };
}

function deriveBaseState(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  at: Date,
  slices: readonly ProjectedSlice[],
): ProjectedCoverageState {
  if (grant.origin === "replacement") {
    return deriveReplacementState(grant, lifecycle, at);
  }
  const base = deriveState(grant, lifecycle, at);
  if (grant.startsOn !== "invoice" || slices.length === 0) return base;
  if (base.status === "cancelled" || grant.historicalState !== undefined) return base;
  const atMs = at.getTime();
  if (lifecycle.dateCorrections.some((correction) => correction.recordedAt.getTime() <= atMs)) {
    return base;
  }
  const known = slices.filter((slice) => slice.recordedAt.getTime() <= atMs);
  if (known.length === 0) return base;
  const term = new Term(grant.snapshot.term.length, grant.snapshot.term.unit);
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

function deriveState(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  at: Date,
): ProjectedCoverageState {
  const atMs = at.getTime();
  let startsAt = grant.startsAt;
  let endsAt = grant.endsAt;
  let pendingReason: string | undefined;
  const term = new Term(grant.snapshot.term.length, grant.snapshot.term.unit);
  const events: (
    | {
        readonly at: number;
        readonly rank: number;
        readonly id: string;
        readonly kind: "correction";
        readonly correction: ProjectedCorrection;
      }
    | {
        readonly at: number;
        readonly rank: number;
        readonly id: string;
        readonly kind: "activation";
        readonly activation: ProjectedActivation;
      }
  )[] = [
    ...lifecycle.dateCorrections
      .filter((correction) => correction.recordedAt.getTime() <= atMs)
      .map((correction) => ({
        at: correction.recordedAt.getTime(),
        rank: 0,
        id: correction.id,
        kind: "correction" as const,
        correction,
      })),
    ...lifecycle.activations
      .filter((activation) => activation.recordedAt.getTime() <= atMs)
      .map((activation) => ({
        at: activation.recordedAt.getTime(),
        rank: 1,
        id: activation.id,
        kind: "activation" as const,
        activation,
      })),
  ].toSorted((left, right) => {
    if (left.at !== right.at) return left.at - right.at;
    if (left.rank !== right.rank) return left.rank - right.rank;
    return compareText(left.id, right.id);
  });
  for (const event of events) {
    if (event.kind === "correction") {
      startsAt = event.correction.newStartsAt;
      endsAt = event.correction.newEndsAt;
      pendingReason = undefined;
    } else if (event.activation.startsAt !== undefined) {
      startsAt = event.activation.startsAt;
      endsAt = term.endsAt(event.activation.startsAt);
      pendingReason = undefined;
    } else if (event.activation.pendingReason !== undefined) {
      pendingReason = event.activation.pendingReason;
    }
  }
  const cancellation = lifecycle.cancellation;
  if (cancellation !== null && cancellation.recordedAt.getTime() <= atMs) {
    return {
      status: "cancelled",
      ...(startsAt !== undefined ? { startsAt } : {}),
      ...(endsAt !== undefined ? { endsAt } : {}),
      cancelledAt: cancellation.recordedAt,
      cancellationReason: cancellation.reason,
    };
  }
  if (grant.historicalState === "annulled") {
    return {
      status: "cancelled",
      ...(startsAt !== undefined ? { startsAt } : {}),
      ...(endsAt !== undefined ? { endsAt } : {}),
      cancelledAt: grant.occurredAt ?? grant.recordedAt,
      cancellationReason: grant.reason ?? "historical annulled grant",
    };
  }
  const hasCorrections = lifecycle.dateCorrections.some(
    (correction) => correction.recordedAt.getTime() <= atMs,
  );
  if (grant.historicalState === "expired" && !hasCorrections) {
    return {
      status: "expired",
      ...(startsAt !== undefined ? { startsAt } : {}),
      ...(endsAt !== undefined ? { endsAt } : {}),
    };
  }
  if (startsAt === undefined || endsAt === undefined) {
    return {
      status: "pending",
      pendingReason: pendingReason ?? `startsOn ${grant.startsOn} date is unknown`,
    };
  }
  const base = { startsAt, endsAt };
  if (atMs < startsAt.getTime()) {
    return {
      status: "pending",
      pendingReason: pendingReason ?? `starts at ${startsAt.toISOString()}`,
      ...base,
    };
  }
  if (atMs < endsAt.getTime()) {
    return { status: "active", ...base };
  }
  return { status: "expired", ...base };
}

function deriveReplacementState(
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  at: Date,
): ProjectedCoverageState {
  const provenance = grant.replacementProvenance;
  if (provenance === undefined) {
    throw new Error("invariant: replacement grant requires replacement provenance");
  }
  const base = deriveState(grant, lifecycle, at);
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
  grant: GrantProjection,
  lifecycle: GrantLifecycleProjection,
  slices: readonly ProjectedSlice[],
  atMs: number,
): { readonly granted: string; readonly pending: string; readonly available: string } {
  const granted = grant.subject.quantity;
  if (grant.origin === "replacement") {
    const state = deriveReplacementState(grant, lifecycle, new Date(atMs));
    return { granted, pending: "0", available: state.status === "active" ? granted : "0" };
  }
  if (grant.startsOn !== "invoice") {
    return { granted, pending: "0", available: granted };
  }
  const grantedDecimal = Decimal.fromDecimal(granted);
  const known = slices.filter((slice) => slice.recordedAt.getTime() <= atMs);
  const term = new Term(grant.snapshot.term.length, grant.snapshot.term.unit);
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
    const invoicedDecimal = invoiced.length > 0 ? grantedDecimal : ZERO;
    const activeDecimal = active ? grantedDecimal : ZERO;
    return {
      granted,
      pending: grantedDecimal.subtract(invoicedDecimal).toDecimal(),
      available: activeDecimal.toDecimal(),
    };
  }
  let invoicedDecimal = ZERO;
  let activeDecimal = ZERO;
  for (const slice of known) {
    if (slice.occurredAt.getTime() > atMs) continue;
    const amount = slice.quantity === undefined ? ZERO : Decimal.fromDecimal(slice.quantity);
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
  lifecycle: GrantLifecycleProjection,
  atMs: number,
): ProjectedCorrection | undefined {
  let latest: ProjectedCorrection | undefined;
  for (const correction of lifecycle.dateCorrections) {
    if (correction.recordedAt.getTime() > atMs) continue;
    if (latest === undefined || correction.recordedAt.getTime() >= latest.recordedAt.getTime()) {
      latest = correction;
    }
  }
  return latest;
}

function sumExecutions(
  grantId: string,
  executions: readonly ProjectedExecution[],
  effect: "transfer" | "terminate",
  at: Date,
): Decimal {
  let total = ZERO;
  for (const execution of executions) {
    if (execution.grantId !== grantId) continue;
    if (execution.effect !== effect) continue;
    if (effectiveAt(execution).getTime() > at.getTime()) continue;
    total = total.add(Decimal.fromDecimal(execution.quantity));
  }
  return total;
}

function sumOutstandingReservations(
  reservations: readonly ProjectedReservation[],
  executions: readonly ProjectedExecution[],
  at: Date,
): Decimal {
  let total = ZERO;
  for (const reservation of reservations) {
    if (!reservationActiveAt(reservation, at)) continue;
    total = total.add(outstandingReservation(reservation, executions, at));
  }
  return total;
}

function reservationActiveAt(reservation: ProjectedReservation, at: Date): boolean {
  if (reservation.createdAt.getTime() > at.getTime()) return false;
  if (reservation.releasedAt === undefined) return true;
  return reservation.releasedAt.getTime() > at.getTime();
}

function outstandingReservation(
  reservation: ProjectedReservation,
  executions: readonly ProjectedExecution[],
  at: Date,
): Decimal {
  let effective = ZERO;
  const atMs = at.getTime();
  for (const execution of executions) {
    if (execution.claimId !== reservation.claimId) continue;
    if (execution.lineId !== reservation.lineId) continue;
    if (effectiveAt(execution).getTime() > atMs) continue;
    effective = effective.add(Decimal.fromDecimal(execution.quantity));
  }
  const quantity = Decimal.fromDecimal(reservation.quantity);
  const consumed = effective.subtract(Decimal.fromDecimal(reservation.executedBaseline));
  if (consumed.compare(ZERO) <= 0) return quantity;
  const clamped = consumed.compare(quantity) > 0 ? quantity : consumed;
  const remaining = quantity.subtract(clamped);
  return remaining.compare(ZERO) < 0 ? ZERO : remaining;
}

function effectiveAt(execution: ProjectedExecution): Date {
  return new Date(Math.max(execution.occurredAt.getTime(), execution.recordedAt.getTime()));
}

function subtractDecimalFloorZero(base: Decimal, ...parts: readonly Decimal[]): Decimal {
  let remaining = base;
  for (const part of parts) {
    remaining = remaining.subtract(part);
  }
  return remaining.compare(ZERO) < 0 ? ZERO : remaining;
}

function projectActivation(activation: ProjectedActivation): GrantActivationDto {
  return {
    id: activation.id,
    trigger: activation.trigger,
    ...(activation.startsAt !== undefined ? { startsAt: activation.startsAt.toISOString() } : {}),
    ...(activation.pendingReason !== undefined ? { pendingReason: activation.pendingReason } : {}),
    factKey: activation.factKey,
    ...(activation.actorId !== undefined ? { actorId: activation.actorId } : {}),
    ...(activation.reason !== undefined ? { reason: activation.reason } : {}),
    recordedAt: activation.recordedAt.toISOString(),
  };
}

function projectCorrection(correction: ProjectedCorrection): GrantDateCorrectionDto {
  return {
    id: correction.id,
    ...(correction.previousStartsAt !== undefined
      ? { previousStartsAt: correction.previousStartsAt.toISOString() }
      : {}),
    ...(correction.previousEndsAt !== undefined
      ? { previousEndsAt: correction.previousEndsAt.toISOString() }
      : {}),
    newStartsAt: correction.newStartsAt.toISOString(),
    newEndsAt: correction.newEndsAt.toISOString(),
    actorId: correction.actorId,
    reason: correction.reason,
    factKey: correction.factKey,
    recordedAt: correction.recordedAt.toISOString(),
  };
}

function projectCancellation(cancellation: ProjectedCancellation): GrantCancellationDto {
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

function compareText(left: string, right: string): number {
  return compareUtf8(left, right);
}

// `CoverageBalanceDto` y `ReplacementPolicy` se mantienen en la firma de las proyecciones para
// que cualquier cambio de contrato DTO rompa la compilacion de este modulo interno.
export type ProjectedCoverageBalance = CoverageBalanceDto;
export type ProjectedReplacementPolicy = ReplacementPolicy;
