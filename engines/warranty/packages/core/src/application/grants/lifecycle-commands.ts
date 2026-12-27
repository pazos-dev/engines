import {
  GrantActivationFact,
  GrantCancellation,
  GrantDateCorrection,
  GrantError,
  GrantId,
  GrantRules,
  GrantSourceFact,
  PolicyRules,
} from "../../domain/index.js";
import type { GrantLifecycle, PolicyStartsOn } from "../../domain/index.js";

import { GrantApplicationError } from "./errors.js";
import type { GrantDateCorrectionGuard, WarrantyGrantStore } from "./ports.js";
import type {
  ActivateGrantInput,
  CancelGrantInput,
  CorrectGrantDatesInput,
  GrantCoverageDto,
} from "./dto.js";
import { buildGrantActivatedEvent, buildGrantCancelledEvent } from "./grant-events.js";
import { grantCoverageToDto } from "./mappers.js";
import { hasCommittedReservationAt } from "../claims/reservation-capacity.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { IdempotencyError } from "../shared/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";

const ACTIVATE_OPERATION = "activate-grant";
const CORRECT_OPERATION = "correct-grant-dates";
const CANCEL_OPERATION = "cancel-grant";

export interface GrantLifecycleCommandOptions {
  readonly idGenerator: IdGenerator;
  readonly clock: Clock;
  readonly correctionGuard?: GrantDateCorrectionGuard;
}

interface DesiredActivation {
  readonly trigger: PolicyStartsOn;
  readonly startsAt: Date | undefined;
  readonly pendingReason: string | undefined;
  readonly factKey: string;
  readonly actorId: string | undefined;
  readonly reason: string | undefined;
}

export async function runActivateGrant(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: ActivateGrantInput,
): Promise<GrantCoverageDto> {
  requireCommandObject(input, "activateGrant");
  const grantId = GrantId.from(input.grantId);
  const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
  const recordedAt = parseRecordedAt(input.recordedAt, options.clock);
  const startsAt = GrantRules.optionalInstant(input.startsAt, () => GrantError.invalidStartsAt());
  const pendingReason = GrantRules.optionalPendingReason(input.pendingReason);
  if (startsAt === undefined) {
    if (pendingReason === undefined) {
      throw GrantError.pendingReasonRequired();
    }
  } else if (pendingReason !== undefined) {
    throw GrantError.invalidPendingReason(
      "pendingReason is only valid when the activation startsAt is unknown",
    );
  }
  const requestedTrigger =
    input.trigger === undefined ? undefined : PolicyRules.parseStartsOn(input.trigger);
  const actorId = GrantRules.optionalText(input.actorId, () => GrantError.invalidActorId());
  const reason = GrantRules.optionalText(input.reason, () => GrantError.invalidReason());
  const fact = toSourceFact(input.fact);

  return store.run(store.scope, async () => {
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw GrantApplicationError.grantNotFound(grantId.value);
    }
    const trigger = requestedTrigger ?? grant.startsOn;
    if (trigger !== grant.startsOn) {
      throw GrantError.invalidActivationTrigger();
    }
    if (
      (trigger === "manual" || trigger === "activation") &&
      (actorId === undefined || reason === undefined)
    ) {
      if (actorId === undefined) {
        throw GrantError.invalidActorId();
      }
      throw GrantError.invalidReason();
    }
    const resolvedFact =
      fact === undefined ? undefined : GrantRules.resolveSourceFact(fact, grant.subject);
    const factKey = resolvedFact === undefined ? "activation-request" : sourceFactKey(resolvedFact);
    const desired: DesiredActivation = {
      trigger,
      startsAt,
      pendingReason,
      factKey,
      actorId,
      reason,
    };
    const fingerprint = lifecycleFingerprint({
      grantId: grantId.value,
      trigger,
      startsAt: startsAt?.toISOString() ?? null,
      pendingReason: pendingReason ?? null,
      factKey,
      actorId: actorId ?? null,
      reason: reason ?? null,
    });
    const claim = await store.idempotency.claim({
      scope: store.scope.companyId,
      operation: ACTIVATE_OPERATION,
      key: idempotencyKey,
      fingerprint,
    });
    if (claim.status === "replayed") {
      return storedCoverage(claim.result, ACTIVATE_OPERATION);
    }
    const lifecycle = await store.lifecycle.loadForUpdate(grantId);
    const slices = await store.lifecycle.listInvoiceSlices(grantId);
    const reservations = await store.claims.listReservationsByGrant(grantId);
    const executions = await store.claims.listExecutionsByGrant(grantId);
    if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
      throw GrantError.cancelledGrant();
    }
    if (grant.historicalState === "expired") {
      throw GrantError.expiredGrant();
    }

    const existing = latestActivationFact(lifecycle.activations);
    if (existing !== undefined) {
      if (matchesActivation(existing, desired)) {
        return completeWithCoverage({
          store,
          operation: ACTIVATE_OPERATION,
          key: idempotencyKey,
          claimId: claim.claimId,
          grantId,
          dto: grantCoverageToDto(grant, lifecycle, recordedAt, slices, reservations, executions),
        });
      }
      const completesPending = existing.startsAt === undefined && desired.startsAt !== undefined;
      if (
        !completesPending ||
        lifecycle.dateCorrections.length > 0 ||
        recordedAt.getTime() <= latestLifecycleInstant(grant.recordedAt, lifecycle).getTime()
      ) {
        throw GrantError.activationConflict();
      }
    } else {
      if (lifecycle.dateCorrections.length > 0) {
        throw GrantError.activationConflict();
      }
      if (grant.startsAt !== undefined || grant.endsAt !== undefined) {
        if (
          startsAt === undefined ||
          grant.startsAt === undefined ||
          startsAt.getTime() !== grant.startsAt.getTime()
        ) {
          throw GrantError.activationConflict();
        }
        if (
          resolvedFact !== undefined &&
          grant.sourceFact !== undefined &&
          sourceFactKey(grant.sourceFact) !== factKey
        ) {
          throw GrantError.activationConflict();
        }
      }
    }

    const activation = GrantActivationFact.create({
      id: options.idGenerator.newId(),
      grantId,
      trigger,
      ...(startsAt !== undefined ? { startsAt } : {}),
      ...(pendingReason !== undefined ? { pendingReason } : {}),
      factKey,
      ...(actorId !== undefined ? { actorId } : {}),
      ...(reason !== undefined ? { reason } : {}),
      recordedAt,
    });
    const inserted = await store.lifecycle.insertActivation(activation);
    if (inserted === "existing") {
      const reloaded = await store.lifecycle.loadForUpdate(grantId);
      const existingFact = latestActivationFact(reloaded.activations);
      if (existingFact === undefined || !matchesActivation(existingFact, desired)) {
        throw GrantError.activationConflict();
      }
      return completeWithCoverage({
        store,
        operation: ACTIVATE_OPERATION,
        key: idempotencyKey,
        claimId: claim.claimId,
        grantId,
        dto: grantCoverageToDto(grant, reloaded, recordedAt, slices, reservations, executions),
      });
    }
    if (
      activation.startsAt !== undefined &&
      !(activation.trigger === "invoice" && slices.length > 0)
    ) {
      await store.outbox.enqueue(buildGrantActivatedEvent(grant, activation));
    }
    const nextLifecycle: GrantLifecycle = {
      ...lifecycle,
      activations: [...lifecycle.activations, activation],
    };
    return completeWithCoverage({
      store,
      operation: ACTIVATE_OPERATION,
      key: idempotencyKey,
      claimId: claim.claimId,
      grantId,
      dto: grantCoverageToDto(grant, nextLifecycle, recordedAt, slices, reservations, executions),
    });
  });
}

export async function runCorrectGrantDates(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: CorrectGrantDatesInput,
): Promise<GrantCoverageDto> {
  requireCommandObject(input, "correctGrantDates");
  const grantId = GrantId.from(input.grantId);
  const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
  const newStartsAt = GrantRules.requireInstant(input.startsAt, () => GrantError.invalidStartsAt());
  const actorId = GrantRules.requireActorId(input.actorId);
  const reason = GrantRules.requireReason(input.reason);
  const recordedAt = parseRecordedAt(input.recordedAt, options.clock);
  const factKey = `correction:${idempotencyKey}`;
  const fingerprint = lifecycleFingerprint({
    grantId: grantId.value,
    startsAt: newStartsAt.toISOString(),
    actorId,
    reason,
  });

  return store.run(store.scope, async () => {
    const claim = await store.idempotency.claim({
      scope: store.scope.companyId,
      operation: CORRECT_OPERATION,
      key: idempotencyKey,
      fingerprint,
    });
    if (claim.status === "replayed") {
      return storedCoverage(claim.result, CORRECT_OPERATION);
    }
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw GrantApplicationError.grantNotFound(grantId.value);
    }
    const lifecycle = await store.lifecycle.loadForUpdate(grantId);
    const slices = await store.lifecycle.listInvoiceSlices(grantId);
    const reservations = await store.claims.listReservationsByGrant(grantId);
    const executions = await store.claims.listExecutionsByGrant(grantId);
    if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
      throw GrantError.cancelledGrant();
    }
    if (options.correctionGuard !== undefined) {
      await options.correctionGuard.assertDatesCorrectionAllowed(grantId, newStartsAt);
    }
    const latestLifecycleAt = [
      ...lifecycle.activations.map((fact) => fact.recordedAt.getTime()),
      ...lifecycle.dateCorrections.map((correction) => correction.recordedAt.getTime()),
    ].reduce<number | undefined>(
      (latest, at) => (latest === undefined || at > latest ? at : latest),
      undefined,
    );
    if (latestLifecycleAt !== undefined && recordedAt.getTime() <= latestLifecycleAt) {
      throw GrantError.dateCorrectionOutOfOrder();
    }
    const currentAt = latestLifecycleInstant(grant.recordedAt, lifecycle);
    const current = GrantRules.deriveState(grant, lifecycle, currentAt);
    if (
      (current.startsAt === undefined || current.endsAt === undefined) &&
      grant.historicalState !== "expired"
    ) {
      throw GrantError.dateCorrectionRequiresDates();
    }
    if (current.startsAt !== undefined && current.startsAt.getTime() === newStartsAt.getTime()) {
      throw GrantError.redundantDateCorrection();
    }
    const newEndsAt = grant.snapshot.term.endsAt(newStartsAt);
    const correction = GrantDateCorrection.create({
      id: options.idGenerator.newId(),
      grantId,
      ...(current.startsAt !== undefined ? { previousStartsAt: current.startsAt } : {}),
      ...(current.endsAt !== undefined ? { previousEndsAt: current.endsAt } : {}),
      newStartsAt,
      newEndsAt,
      actorId,
      reason,
      factKey,
      recordedAt,
    });
    await store.lifecycle.insertDateCorrection(correction);
    const nextLifecycle: GrantLifecycle = {
      ...lifecycle,
      dateCorrections: [...lifecycle.dateCorrections, correction],
    };
    return completeWithCoverage({
      store,
      operation: CORRECT_OPERATION,
      key: idempotencyKey,
      claimId: claim.claimId,
      grantId,
      dto: grantCoverageToDto(grant, nextLifecycle, recordedAt, slices, reservations, executions),
    });
  });
}

export async function runCancelGrant(
  store: WarrantyGrantStore,
  options: GrantLifecycleCommandOptions,
  input: CancelGrantInput,
): Promise<GrantCoverageDto> {
  requireCommandObject(input, "cancelGrant");
  const grantId = GrantId.from(input.grantId);
  const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
  const actorId = GrantRules.requireActorId(input.actorId);
  const reason = GrantRules.requireReason(input.reason);
  const recordedAt = parseRecordedAt(input.recordedAt, options.clock);
  const fingerprint = lifecycleFingerprint({
    grantId: grantId.value,
    actorId,
    reason,
  });

  return store.run(store.scope, async () => {
    const claim = await store.idempotency.claim({
      scope: store.scope.companyId,
      operation: CANCEL_OPERATION,
      key: idempotencyKey,
      fingerprint,
    });
    if (claim.status === "replayed") {
      return storedCoverage(claim.result, CANCEL_OPERATION);
    }
    const grant = await store.grants.findById(grantId);
    if (grant === null) {
      throw GrantApplicationError.grantNotFound(grantId.value);
    }
    const lifecycle = await store.lifecycle.loadForUpdate(grantId);
    const slices = await store.lifecycle.listInvoiceSlices(grantId);
    const reservations = await store.claims.listReservationsByGrant(grantId);
    const executions = await store.claims.listExecutionsByGrant(grantId);
    if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
      throw GrantError.alreadyCancelled();
    }
    if (hasCommittedReservationAt(reservations, recordedAt)) {
      throw GrantError.activeReservations(grantId.value);
    }
    if (executions.some((execution) => execution.effect !== "preserve")) {
      throw GrantError.irreversibleExecutions(grantId.value);
    }
    const cancellation = GrantCancellation.create({
      id: options.idGenerator.newId(),
      grantId,
      actorId,
      reason,
      factKey: `cancel:${idempotencyKey}`,
      recordedAt,
    });
    const inserted = await store.lifecycle.insertCancellation(cancellation);
    if (inserted === "existing") {
      throw GrantError.alreadyCancelled();
    }
    await store.outbox.enqueue(buildGrantCancelledEvent(cancellation));
    const nextLifecycle: GrantLifecycle = { ...lifecycle, cancellation };
    return completeWithCoverage({
      store,
      operation: CANCEL_OPERATION,
      key: idempotencyKey,
      claimId: claim.claimId,
      grantId,
      dto: grantCoverageToDto(grant, nextLifecycle, recordedAt, slices, reservations, executions),
    });
  });
}

interface CompleteArgs {
  readonly store: WarrantyGrantStore;
  readonly operation: string;
  readonly key: string;
  readonly claimId: string;
  readonly grantId: GrantId;
  readonly dto: GrantCoverageDto;
}

async function completeWithCoverage(args: CompleteArgs): Promise<GrantCoverageDto> {
  const completed = await args.store.idempotency.complete({
    scope: args.store.scope.companyId,
    operation: args.operation,
    key: args.key,
    claimId: args.claimId,
    resultRef: args.grantId.value,
    result: args.dto,
  });
  if (!completed) {
    throw IdempotencyError.inProgress(args.operation);
  }
  return args.dto;
}

function latestActivationFact(
  facts: readonly GrantActivationFact[],
): GrantActivationFact | undefined {
  return [...facts]
    .toSorted((left, right) => {
      const difference = left.recordedAt.getTime() - right.recordedAt.getTime();
      if (difference !== 0) return difference;
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    })
    .at(-1);
}

function matchesActivation(fact: GrantActivationFact, desired: DesiredActivation): boolean {
  if (
    fact.trigger !== desired.trigger ||
    fact.factKey !== desired.factKey ||
    fact.pendingReason !== desired.pendingReason ||
    fact.actorId !== desired.actorId ||
    fact.reason !== desired.reason
  ) {
    return false;
  }
  const factStartsAt = fact.startsAt;
  if (factStartsAt === undefined || desired.startsAt === undefined) {
    return factStartsAt === desired.startsAt;
  }
  return factStartsAt.getTime() === desired.startsAt.getTime();
}

function latestLifecycleInstant(recordedAt: Date, lifecycle: GrantLifecycle): Date {
  let max = recordedAt.getTime();
  for (const fact of lifecycle.activations) {
    max = Math.max(max, fact.recordedAt.getTime());
  }
  for (const correction of lifecycle.dateCorrections) {
    max = Math.max(max, correction.recordedAt.getTime());
  }
  if (lifecycle.cancellation !== null) {
    max = Math.max(max, lifecycle.cancellation.recordedAt.getTime());
  }
  return new Date(max);
}

function lifecycleFingerprint(payload: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(payload));
}

function storedCoverage(result: unknown, operation: string): GrantCoverageDto {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  const record = result as Record<string, unknown>;
  if (
    typeof record.grantId !== "string" ||
    typeof record.status !== "string" ||
    typeof record.at !== "string"
  ) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return result as GrantCoverageDto;
}

function toSourceFact(value: unknown): GrantSourceFact | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isObject(value)) {
    throw GrantError.invalidSourceFact("source fact must be an object");
  }
  const record = value as Record<string, unknown>;
  return GrantSourceFact.create({
    producer: record.producer,
    factKind: record.factKind,
    factId: record.factId,
    ...(record.sourceDocumentId !== undefined ? { sourceDocumentId: record.sourceDocumentId } : {}),
    ...(record.sourceLineId !== undefined ? { sourceLineId: record.sourceLineId } : {}),
    ...(record.unitId !== undefined ? { unitId: record.unitId } : {}),
  });
}

function sourceFactKey(fact: GrantSourceFact): string {
  return JSON.stringify([
    fact.producer,
    fact.factKind,
    fact.factId,
    fact.sourceLineId ?? "",
    fact.unitId?.value ?? "",
  ]);
}

function parseRecordedAt(value: unknown, clock: Clock): Date {
  return GrantRules.parseRecordedAt(value ?? clock.now());
}

function requireCommandObject(value: unknown, command: string): void {
  if (!isObject(value)) {
    throw GrantApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw GrantApplicationError.invalidCommand("idempotencyKey must be a non-empty string");
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
