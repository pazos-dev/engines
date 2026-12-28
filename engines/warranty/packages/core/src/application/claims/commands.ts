import { Decimal } from "@pazos-dev/money";
import {
  ClaimError,
  ClaimExternalAuthorization,
  ClaimId,
  ClaimResolution,
  ClaimRules,
  CounterpartyId,
  CoverageReservation,
  CoverageTransfer,
  CoverageTransferRules,
  EvidenceReference,
  EvidenceRules,
  ExecutionError,
  ExecutionReference,
  ExecutionRules,
  GrantId,
  GrantSourceFact,
  PhysicalReference,
  Quantity,
  ReplacementProvenance,
  ResolutionError,
  ResolutionLine,
  ResolutionRules,
  SellableId,
  UnitId,
  WarrantyClaim,
  WarrantyExecution,
  WarrantyGrant,
  WarrantySubject,
} from "../../domain/index.js";
import type { DerivedGrantState, EvidenceKind, GrantLifecycle } from "../../domain/index.js";
import { grantCoverageToDto, resolveCoverageState } from "../grants/index.js";
import { grantFingerprint } from "../grants/fingerprint.js";
import {
  buildCoverageTransferredEvent,
  buildGrantRegisteredEvent,
} from "../grants/grant-events.js";
import {
  buildClaimApprovedEvent,
  buildClaimCancelledEvent,
  buildClaimOpenedEvent,
  buildClaimRejectedEvent,
  buildClaimResolvedEvent,
  buildCoverageTerminatedEvent,
  buildExecutionConfirmedEvent,
  buildResolutionRevisedEvent,
} from "./claim-events.js";
import { grantToDto } from "../grants/mappers.js";
import type { GrantInvoiceSliceFact, WarrantyGrantStore } from "../grants/index.js";
import {
  executionKnownAt,
  outstandingReservationQuantityAt,
  sumOutstandingReservationsAt,
  sumTerminatedForGrantAt,
  sumTransferredForGrantAt,
} from "../grants/coverage-balance.js";
import { IdempotencyError } from "../shared/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { ClaimApplicationError } from "./errors.js";
import type {
  AddClaimEvidenceInput,
  CancelClaimInput,
  ClaimCancellationGuardInput,
  ClaimDto,
  ClaimResolutionDto,
  ClaimTransitionCommandInput,
  ConfirmExecutionInput,
  ConfirmReplacementInput,
  OpenClaimInput,
  RemoveClaimEvidenceInput,
  ReplacementContinuityInput,
  ReplacementResultDto,
  ReviseResolutionInput,
  StartExecutionInput,
} from "./dto.js";
import { claimToDto, coverageTransferToDto, executionToDto, resolutionToDto } from "./mappers.js";
import {
  sumOtherCommittedOutstandingReservationsAt,
  subtractFloorZero,
} from "./reservation-capacity.js";
import type { ClaimMutation } from "./ports.js";

export interface ClaimCommandsOptions {
  readonly idGenerator: IdGenerator;
  readonly clock: Clock;
}

const OPEN_CLAIM = "open-claim";
const START_REVIEW = "start-claim-review";
const APPROVE_CLAIM = "approve-claim";
const REJECT_CLAIM = "reject-claim";
const CANCEL_CLAIM = "cancel-claim";
const ADD_EVIDENCE = "add-claim-evidence";
const REMOVE_EVIDENCE = "remove-claim-evidence";
const REVISE_RESOLUTION = "revise-claim-resolution";
const START_EXECUTION = "start-claim-execution";
const CONFIRM_EXECUTION = "confirm-claim-execution";
const CONFIRM_REPLACEMENT = "confirm-claim-replacement";

type TransitionTarget = "inReview" | "approved" | "rejected" | "inExecution" | "cancelled";

/** Comandos del ciclo de vida del reclamo, su evidencia, resolucion y autorizacion externa. */
export class ClaimCommands {
  readonly #store: WarrantyGrantStore;
  readonly #idGenerator: IdGenerator;
  readonly #clock: Clock;

  constructor(store: WarrantyGrantStore, options: ClaimCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
    this.#clock = options.clock;
  }

  async openClaim(input: OpenClaimInput): Promise<ClaimDto> {
    requireCommandObject(input, "openClaim");
    const grantId = GrantId.from(input.grantId);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const quantity = ClaimRules.requireQuantity(input.quantity);
    const description = ClaimRules.requireDescription(input.description);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const explicitOpenedAt =
      input.openedAt === undefined || input.openedAt === null
        ? undefined
        : ClaimRules.parseOpenedAt(input.openedAt);
    const explicitId = input.id === undefined ? undefined : ClaimId.from(input.id);
    const relatedClaimId =
      input.relatedClaimId === undefined || input.relatedClaimId === null
        ? undefined
        : ClaimId.from(input.relatedClaimId);
    const rawEvidence = parseEvidenceInputList(input.evidence);
    const authorization =
      input.externalAuthorization === undefined || input.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(input.externalAuthorization);
    if (
      authorization !== undefined &&
      !rawEvidence.some((item) => item.documentId === authorization.evidenceDocumentId)
    ) {
      throw ClaimError.authorizationEvidenceNotFound(authorization.evidenceDocumentId);
    }
    const fingerprint = claimFingerprint({
      ...(explicitId !== undefined ? { id: explicitId.value } : {}),
      grantId: grantId.value,
      counterpartyId: counterpartyId.value,
      quantity: normalizeDecimal(quantity.toDecimal()),
      description,
      actorId,
      openedAt: explicitOpenedAt?.toISOString() ?? null,
      relatedClaimId: relatedClaimId?.value ?? null,
      evidence: rawEvidence
        .map((item) => ({
          documentId: item.documentId,
          kind: item.kind,
          description: item.description ?? null,
          addedAt: item.addedAt?.toISOString() ?? null,
          actorId: item.actorId ?? null,
        }))
        .toSorted((left, right) => compareText(left.documentId, right.documentId)),
      externalAuthorization: authorization?.toJSON() ?? null,
    });

    return this.#runIdempotent(
      OPEN_CLAIM,
      idempotencyKey,
      fingerprint,
      async () => {
        const claimId = explicitId ?? ClaimId.from(this.#idGenerator.newId());
        const openedAt = explicitOpenedAt ?? ClaimRules.parseOpenedAt(this.#clock.now());
        const evidence = materializeEvidence(rawEvidence, openedAt, actorId);
        const grant = await this.#store.grants.findById(grantId);
        if (grant === null) {
          throw ClaimApplicationError.grantNotFound(grantId.value);
        }
        if (!grant.counterpartyId.equals(counterpartyId) && authorization === undefined) {
          throw ClaimApplicationError.counterpartyMismatch(
            grantId.value,
            grant.counterpartyId.value,
            counterpartyId.value,
          );
        }
        const lifecycle = await this.#store.lifecycle.load(grantId);
        const slices = await this.#store.lifecycle.listInvoiceSlices(grantId);
        const executions = await this.#store.claims.listExecutionsByGrant(grantId);
        if (grant.historicalState === "annulled" || lifecycle.cancellation !== null) {
          throw ClaimApplicationError.grantCancelled(grantId.value);
        }
        ClaimRules.requireQuantity(quantity, grant.subject.kind === "unit");
        const atOpened = resolveCoverageState(grant, lifecycle, openedAt, slices, executions);
        if (atOpened.status === "cancelled") {
          throw ClaimApplicationError.grantCancelled(grantId.value);
        }
        if (atOpened.status === "pending") {
          throw ClaimApplicationError.grantNotActive(grantId.value, atOpened.pendingReason);
        }
        if (atOpened.status === "expired" && authorization === undefined) {
          throw ClaimApplicationError.externalAuthorizationRequired(grantId.value);
        }
        const reservations = await this.#store.claims.listReservationsByGrant(grantId);
        const requested = Decimal.fromDecimal(quantity.toDecimal());
        const anchored =
          atOpened.status === "expired"
            ? expiredAuthorizedGrossCoverage(grant, slices, atOpened, openedAt)
            : Decimal.fromDecimal(
                grantCoverageToDto(grant, lifecycle, openedAt, slices, [], []).balance.available,
              );
        const available = subtractFloorZero(
          subtractFloorZero(
            subtractFloorZero(anchored, sumTerminatedForGrantAt(grant.id, executions, openedAt)),
            sumTransferredForGrantAt(grant.id, executions, openedAt),
          ),
          sumOtherCommittedOutstandingReservationsAt(reservations, openedAt, undefined, executions),
        );
        if (requested.compare(available) > 0) {
          throw ClaimApplicationError.insufficientCoverage(
            grantId.value,
            quantity.toDecimal(),
            available.toDecimal(),
          );
        }
        if (relatedClaimId !== undefined) {
          const related = await this.#store.claims.findById(relatedClaimId);
          if (related === null) {
            throw ClaimApplicationError.claimNotFound(relatedClaimId.value);
          }
        }
        const claim = WarrantyClaim.create({
          id: claimId,
          grantId,
          counterpartyId,
          quantity,
          description,
          evidence,
          status: "open",
          actorId,
          openedAt,
          version: 1,
          history: [],
          ...(relatedClaimId !== undefined ? { relatedClaimId } : {}),
          ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
          unitSubject: grant.subject.kind === "unit",
        });
        await this.#store.claims.insert(claim);
        await this.#store.outbox.enqueue(buildClaimOpenedEvent(claim));
        return { resultRef: claim.id.value, result: claimToDto(claim) };
      },
      storedClaimResult,
    );
  }

  async startClaimReview(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("startClaimReview", START_REVIEW, "inReview", input);
  }

  async approveClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("approveClaim", APPROVE_CLAIM, "approved", input);
  }

  async rejectClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("rejectClaim", REJECT_CLAIM, "rejected", input);
  }

  async startExecution(input: StartExecutionInput): Promise<ClaimDto> {
    return this.#transition("startExecution", START_EXECUTION, "inExecution", input);
  }

  async cancelClaim(input: CancelClaimInput): Promise<ClaimDto> {
    requireCommandObject(input, "cancelClaim");
    const guard = parseCancellationGuard(input.cancellationGuard);
    return this.#transition("cancelClaim", CANCEL_CLAIM, "cancelled", input, guard);
  }

  async confirmExecution(input: ConfirmExecutionInput): Promise<ClaimDto> {
    requireCommandObject(input, "confirmExecution");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const lineId = ExecutionRules.requireLineId(input.lineId);
    const quantity = ExecutionRules.requireQuantity(input.quantity);
    const occurredAt = parseExecutionOccurredAt(input.occurredAt, input.executionDate);
    const explicitRecordedAt = parseExecutionRecordedAt(input.recordedAt, input.at);
    const reference = ExecutionReference.create(input.reference);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const process =
      input.process === undefined || input.process === null
        ? undefined
        : ExecutionRules.optionalText(input.process, () => ExecutionError.invalidProcess());
    const reason = ClaimRules.optionalText(input.reason, () => ClaimError.invalidReason());
    const explicitExecutionId =
      input.executionId === undefined || input.executionId === null
        ? undefined
        : ExecutionRules.requireId(input.executionId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      lineId,
      quantity: normalizeDecimal(quantity.toDecimal()),
      occurredAt: occurredAt.toISOString(),
      recordedAt: explicitRecordedAt?.toISOString() ?? null,
      reference: reference.toJSON(),
      actorId,
      process: process ?? null,
      reason: reason ?? null,
      ...(explicitExecutionId !== undefined ? { executionId: explicitExecutionId } : {}),
    });

    return this.#runIdempotent(
      CONFIRM_EXECUTION,
      idempotencyKey,
      fingerprint,
      async () => {
        if (explicitExecutionId !== undefined) {
          const existingExecution = await this.#store.claims.findExecutionById(explicitExecutionId);
          if (existingExecution !== null) {
            const samePayload =
              existingExecution.claimId.equals(claimId) &&
              existingExecution.lineId === lineId &&
              existingExecution.quantity.equals(quantity) &&
              existingExecution.reference.equals(reference) &&
              existingExecution.occurredAt.getTime() === occurredAt.getTime() &&
              existingExecution.actorId === actorId &&
              existingExecution.process === process;
            const sameRecordedAt =
              explicitRecordedAt === undefined ||
              existingExecution.recordedAt.getTime() === explicitRecordedAt.getTime();
            if (!samePayload || !sameRecordedAt) {
              throw ExecutionError.factConflict(explicitExecutionId);
            }
            const existingClaim = await this.#store.claims.findById(claimId);
            if (existingClaim === null) {
              throw ClaimApplicationError.claimNotFound(claimId.value);
            }
            const revision = await this.#store.claims.currentResolutionRevision(claimId);
            return {
              resultRef: existingClaim.id.value,
              result: claimToDto(existingClaim, revision ?? undefined),
            };
          }
        }
        const current = await this.#loadForVersion(claimId, expectedVersion);
        if (current.status !== "approved" && current.status !== "inExecution") {
          throw ClaimApplicationError.executionNotAllowed(claimId.value, current.status);
        }
        const resolution = await this.#requireCurrentResolution(claimId);
        if (resolution.allRejected) {
          throw ClaimApplicationError.effectiveLineRequired(claimId.value);
        }
        const currentLine = resolution.lines.find((item) => item.lineId === lineId);
        if (currentLine === undefined) {
          throw ClaimApplicationError.executionLineNotFound(
            claimId.value,
            lineId,
            resolution.revision,
          );
        }
        if (currentLine.kind === "reject") {
          throw ClaimApplicationError.rejectExecutionNotAllowed(claimId.value, lineId);
        }
        if (currentLine.kind === "replacement") {
          throw ClaimApplicationError.replacementDeferred(claimId.value, lineId);
        }
        const grant = await this.#store.grants.findById(current.grantId);
        if (grant === null) {
          throw ClaimApplicationError.grantNotFound(current.grantId.value);
        }
        const lifecycle = await this.#store.lifecycle.loadForUpdate(current.grantId);
        if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
          throw ClaimApplicationError.grantCancelled(current.grantId.value);
        }
        if (grant.subject.kind === "unit" && !quantity.isOne) {
          throw ClaimApplicationError.executionUnitQuantity(claimId.value, lineId);
        }
        const executions = await this.#store.claims.listExecutionsByClaim(claimId);
        const executedByLine = sumExecutedByLine(executions);
        const zero = Decimal.fromDecimal("0");
        const alreadyExecuted = executedByLine.get(lineId) ?? zero;
        const requestedTotal = alreadyExecuted.add(Decimal.fromDecimal(quantity.toDecimal()));
        const approvedQuantity = Decimal.fromDecimal(currentLine.quantity.toDecimal());
        if (requestedTotal.compare(approvedQuantity) > 0) {
          throw ClaimApplicationError.executionOverQuantity(
            claimId.value,
            lineId,
            quantity.toDecimal(),
            currentLine.quantity.toDecimal(),
          );
        }
        const recordedAt = explicitRecordedAt ?? ExecutionRules.parseRecordedAt(this.#clock.now());
        const execution = WarrantyExecution.create({
          id: explicitExecutionId ?? this.#idGenerator.newId(),
          grantId: current.grantId,
          claimId: current.id,
          revision: resolution.revision,
          lineId: currentLine.lineId,
          kind: currentLine.kind,
          effect: currentLine.effect,
          quantity,
          reference,
          occurredAt,
          recordedAt,
          actorId,
          ...(process !== undefined ? { process } : {}),
        });
        await this.#store.claims.insertExecution(execution);
        if (requestedTotal.compare(approvedQuantity) >= 0) {
          // La reserva sigue activa hasta que TODAS las ejecuciones de la linea sean efectivas
          // (incluidas las ocurridas fuera de orden); el reclamo conserva recordedAt como
          // instante de confirmacion.
          const activeReservations =
            await this.#store.claims.listActiveReservationsByClaim(claimId);
          const reservation = activeReservations.find(
            (item) => item.revision === resolution.revision && item.lineId === lineId,
          );
          let maxEffectiveMs = execution.effectiveAt.getTime();
          for (const recorded of executions) {
            if (recorded.lineId !== lineId) continue;
            maxEffectiveMs = Math.max(maxEffectiveMs, recorded.effectiveAt.getTime());
          }
          const settlementAt = new Date(
            Math.max(maxEffectiveMs, reservation?.createdAt.getTime() ?? maxEffectiveMs),
          );
          const finalized = await this.#store.claims.finalizeReservation(
            claimId,
            resolution.revision,
            lineId,
            currentLine.effect === "terminate" ? "consumed" : "released",
            {
              actorId,
              reason: `execution ${execution.id} completed line ${lineId}`,
              at: settlementAt,
            },
          );
          if (finalized === null) {
            throw ClaimApplicationError.executionReservationNotFound(
              claimId.value,
              resolution.revision,
              lineId,
            );
          }
        }
        const nextExecutedByLine = new Map(executedByLine);
        nextExecutedByLine.set(lineId, requestedTotal);
        const effectiveLines = resolution.lines.filter((item) => !item.isReject);
        const allComplete =
          effectiveLines.length > 0 &&
          effectiveLines.every((item) => {
            const executed = nextExecutedByLine.get(item.lineId) ?? zero;
            return executed.compare(Decimal.fromDecimal(item.quantity.toDecimal())) >= 0;
          });
        const transitionOptions = {
          at: recordedAt,
          actorId,
          ...(reason !== undefined ? { reason } : {}),
        };
        let updated: WarrantyClaim;
        let mutation: ClaimMutation;
        if (current.status === "approved") {
          updated = allComplete
            ? current.resolve({ ...transitionOptions, immediateExecutionConfirmed: true })
            : current.startExecution(transitionOptions);
          mutation = {
            kind: "transition",
            transition: requireTransition(updated),
          };
        } else if (allComplete) {
          updated = current.resolve(transitionOptions);
          mutation = {
            kind: "transition",
            transition: requireTransition(updated),
          };
        } else {
          updated = current.recordExecution(transitionOptions);
          mutation = { kind: "executionRecorded" };
        }
        await this.#store.claims.update(updated, expectedVersion, mutation);
        await this.#store.outbox.enqueue(buildExecutionConfirmedEvent(execution, updated));
        if (execution.effect === "terminate") {
          await this.#store.outbox.enqueue(buildCoverageTerminatedEvent(execution));
        }
        if (updated.status === "resolved") {
          await this.#store.outbox.enqueue(
            buildClaimResolvedEvent(updated, resolution.revision, "execution", execution.id),
          );
        }
        return {
          resultRef: updated.id.value,
          result: claimToDto(updated, resolution.revision),
        };
      },
      storedClaimResult,
    );
  }

  async confirmReplacement(input: ConfirmReplacementInput): Promise<ReplacementResultDto> {
    requireCommandObject(input, "confirmReplacement");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const lineId = ExecutionRules.requireLineId(input.lineId);
    const quantity = ExecutionRules.requireQuantity(input.quantity);
    const occurredAt = parseExecutionOccurredAt(input.occurredAt, input.executionDate);
    const explicitRecordedAt = parseExecutionRecordedAt(input.recordedAt, input.at);
    const reference = ExecutionReference.create(input.reference);
    ExecutionRules.assertReferenceContract("replacement", reference);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const process =
      input.process === undefined || input.process === null
        ? undefined
        : ExecutionRules.optionalText(input.process, () => ExecutionError.invalidProcess());
    const reason = ClaimRules.optionalText(input.reason, () => ClaimError.invalidReason());
    const successorSubject = parseSuccessorSubject(input.successorSubject, quantity, claimId.value);
    const explicitSuccessorGrantId =
      input.successorGrantId === undefined || input.successorGrantId === null
        ? undefined
        : GrantId.from(input.successorGrantId);
    const explicitExecutionId =
      input.executionId === undefined || input.executionId === null
        ? undefined
        : ExecutionRules.requireId(input.executionId);
    const explicitTransferId =
      input.transferId === undefined || input.transferId === null
        ? undefined
        : CoverageTransferRules.requireId(input.transferId);
    const commercialFact =
      input.commercialFact === undefined || input.commercialFact === null
        ? undefined
        : parseCommercialFact(input.commercialFact);
    const continuity = parseReplacementContinuity(input.continuity, {
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      term: input.term,
    });
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      lineId,
      quantity: normalizeDecimal(quantity.toDecimal()),
      occurredAt: occurredAt.toISOString(),
      recordedAt: explicitRecordedAt?.toISOString() ?? null,
      reference: reference.toJSON(),
      successorSubject: successorSubjectFingerprint(successorSubject),
      continuity: {
        startsAt: continuity.startsAt?.toISOString() ?? null,
        endsAt: continuity.endsAt?.toISOString() ?? null,
        actorId: continuity.actorId ?? null,
        reason: continuity.reason ?? null,
        term: continuity.term ?? null,
      },
      actorId,
      process: process ?? null,
      reason: reason ?? null,
      ...(explicitSuccessorGrantId !== undefined
        ? { successorGrantId: explicitSuccessorGrantId.value }
        : {}),
      ...(explicitExecutionId !== undefined ? { executionId: explicitExecutionId } : {}),
      ...(explicitTransferId !== undefined ? { transferId: explicitTransferId } : {}),
      commercialFact: commercialFact?.toJSON() ?? null,
    });

    return this.#runIdempotent(
      CONFIRM_REPLACEMENT,
      idempotencyKey,
      fingerprint,
      async () => {
        const current = await this.#loadForVersion(claimId, expectedVersion);
        if (current.status !== "approved" && current.status !== "inExecution") {
          throw ClaimApplicationError.executionNotAllowed(claimId.value, current.status);
        }
        const resolution = await this.#requireCurrentResolution(claimId);
        if (resolution.allRejected) {
          throw ClaimApplicationError.effectiveLineRequired(claimId.value);
        }
        const currentLine = resolution.lines.find((item) => item.lineId === lineId);
        if (currentLine === undefined) {
          throw ClaimApplicationError.executionLineNotFound(
            claimId.value,
            lineId,
            resolution.revision,
          );
        }
        if (currentLine.kind !== "replacement" || currentLine.effect !== "transfer") {
          throw ClaimApplicationError.replacementLineRequired(
            claimId.value,
            lineId,
            currentLine.kind,
          );
        }
        const grant = await this.#store.grants.findById(current.grantId);
        if (grant === null) {
          throw ClaimApplicationError.grantNotFound(current.grantId.value);
        }
        const lifecycle = await this.#store.lifecycle.loadForUpdate(current.grantId);
        if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
          throw ClaimApplicationError.grantCancelled(current.grantId.value);
        }
        if (grant.subject.kind === "unit" && !quantity.isOne) {
          throw ClaimApplicationError.executionUnitQuantity(claimId.value, lineId);
        }
        if (
          successorSubject.kind !== grant.subject.kind ||
          successorSubject.kind !== grant.snapshot.tracking
        ) {
          throw ClaimApplicationError.replacementSubjectMismatch(
            claimId.value,
            `kind ${successorSubject.kind} does not match grant tracking ${grant.snapshot.tracking}`,
          );
        }
        const executionsByClaim = await this.#store.claims.listExecutionsByClaim(claimId);
        const executedByLine = sumExecutedByLine(executionsByClaim);
        const zero = Decimal.fromDecimal("0");
        const alreadyExecuted = executedByLine.get(lineId) ?? zero;
        const requestedTotal = alreadyExecuted.add(Decimal.fromDecimal(quantity.toDecimal()));
        const approvedQuantity = Decimal.fromDecimal(currentLine.quantity.toDecimal());
        if (requestedTotal.compare(approvedQuantity) > 0) {
          throw ClaimApplicationError.executionOverQuantity(
            claimId.value,
            lineId,
            quantity.toDecimal(),
            currentLine.quantity.toDecimal(),
          );
        }
        const recordedAt = explicitRecordedAt ?? ExecutionRules.parseRecordedAt(this.#clock.now());
        const effectiveAt = new Date(Math.max(occurredAt.getTime(), recordedAt.getTime()));
        const executionsByGrant = await this.#store.claims.listExecutionsByGrant(current.grantId);
        const slices = await this.#store.lifecycle.listInvoiceSlices(current.grantId);
        const sourceState = resolveCoverageState(
          grant,
          lifecycle,
          effectiveAt,
          slices,
          executionsByGrant,
        );
        if (sourceState.status === "cancelled") {
          throw ClaimApplicationError.grantCancelled(current.grantId.value);
        }
        if (sourceState.status === "terminated" || sourceState.status === "replaced") {
          throw ClaimApplicationError.replacementGrantTerminal(
            current.grantId.value,
            sourceState.status,
          );
        }
        const continuityPlan = planReplacementContinuity({
          claimId: claimId.value,
          grant,
          policy: grant.snapshot.replacementPolicy,
          occurredAt,
          sourceEndsAt: sourceState.endsAt ?? grant.endsAt,
          continuity,
          actorId,
          reason,
        });
        const activeReservations = await this.#store.claims.listActiveReservationsByClaim(claimId);
        const reservation = activeReservations.find(
          (item) => item.revision === resolution.revision && item.lineId === lineId,
        );
        if (reservation === undefined) {
          throw ClaimApplicationError.executionReservationNotFound(
            claimId.value,
            resolution.revision,
            lineId,
          );
        }
        let horizonMs = effectiveAt.getTime();
        for (const recorded of executionsByClaim) {
          if (recorded.lineId !== lineId) continue;
          horizonMs = Math.max(horizonMs, recorded.effectiveAt.getTime());
        }
        const outstandingBefore = outstandingReservationQuantityAt(
          reservation,
          executionsByClaim,
          new Date(horizonMs),
        );
        const requestedQuantity = Decimal.fromDecimal(quantity.toDecimal());
        if (requestedQuantity.compare(outstandingBefore) > 0) {
          throw ClaimApplicationError.insufficientCoverage(
            grant.id.value,
            quantity.toDecimal(),
            outstandingBefore.toDecimal(),
          );
        }
        const sourceBase = anchoredEntitlement(
          grant,
          lifecycle,
          slices,
          current,
          executionsByGrant,
        );
        const transferredBefore = sumTransferredForGrantAt(
          grant.id,
          executionsByGrant,
          effectiveAt,
        );
        const terminatedAt = sumTerminatedForGrantAt(grant.id, executionsByGrant, effectiveAt);
        const reservationsByGrant = await this.#store.claims.listReservationsByGrant(
          current.grantId,
        );
        const reservationsExcludingLine = reservationsByGrant.filter(
          (item) =>
            !(
              item.claimId.equals(current.id) &&
              item.revision === resolution.revision &&
              item.lineId === lineId
            ),
        );
        const otherCommitted = sumOutstandingReservationsAt(
          reservationsExcludingLine,
          executionsByGrant,
          effectiveAt,
        );
        const remainingForLine = subtractFloorZero(
          subtractFloorZero(subtractFloorZero(sourceBase, transferredBefore), terminatedAt),
          otherCommitted,
        );
        const totalReservations = sumOutstandingReservationsAt(
          reservationsByGrant,
          executionsByGrant,
          effectiveAt,
        );
        const totalCommitted = transferredBefore.add(terminatedAt).add(totalReservations);
        if (
          requestedQuantity.compare(remainingForLine) > 0 ||
          totalCommitted.compare(sourceBase) > 0
        ) {
          throw ClaimApplicationError.insufficientCoverage(
            grant.id.value,
            quantity.toDecimal(),
            remainingForLine.toDecimal(),
          );
        }
        const successorGrantId =
          explicitSuccessorGrantId ?? GrantId.from(this.#idGenerator.newId());
        await this.#assertReplacementSuccessorAllowed(grant, successorGrantId);
        if (commercialFact !== undefined) {
          const existingByFact = await this.#store.grants.findBySourceFact(commercialFact);
          if (existingByFact !== null) {
            throw ClaimApplicationError.replacementCommercialFactConflict(
              commercialFact.factId,
              existingByFact.id.value,
            );
          }
        }
        const executionId = explicitExecutionId ?? this.#idGenerator.newId();
        const execution = WarrantyExecution.create({
          id: executionId,
          grantId: current.grantId,
          claimId: current.id,
          revision: resolution.revision,
          lineId: currentLine.lineId,
          kind: "replacement",
          effect: "transfer",
          quantity,
          reference,
          occurredAt,
          recordedAt,
          actorId,
          ...(process !== undefined ? { process } : {}),
        });
        const transferId = explicitTransferId ?? this.#idGenerator.newId();
        const transfer = CoverageTransfer.create({
          id: transferId,
          sourceGrantId: current.grantId,
          successorGrantId,
          claimId: current.id,
          resolutionRevision: resolution.revision,
          lineId,
          executionId: execution.id,
          quantity,
          occurredAt,
          recordedAt,
          continuityPolicy: grant.snapshot.replacementPolicy,
          successorStartsAt: continuityPlan.startsAt,
          successorEndsAt: continuityPlan.endsAt,
          actorId: continuityPlan.actorId,
          ...(continuityPlan.reason !== undefined ? { reason: continuityPlan.reason } : {}),
          reference,
        });
        const provenance = ReplacementProvenance.create({
          previousGrantId: current.grantId,
          claimId: current.id,
          resolutionRevision: resolution.revision,
          lineId,
          executionId: execution.id,
          transferId: transfer.id,
          effectiveAt,
          reference,
        });
        const successor = WarrantyGrant.create({
          id: successorGrantId,
          direction: grant.direction,
          subject: successorSubject,
          counterpartyId: grant.counterpartyId,
          snapshot: grant.snapshot,
          origin: "replacement",
          recordedAt,
          occurredAt,
          startsAt: continuityPlan.startsAt,
          endsAt: continuityPlan.endsAt,
          actorId: continuityPlan.actorId,
          ...(continuityPlan.reason !== undefined ? { reason: continuityPlan.reason } : {}),
          ...(commercialFact !== undefined ? { sourceFact: commercialFact } : {}),
          replacementProvenance: provenance,
        });
        await this.#store.claims.insertExecution(execution);
        let inserted;
        try {
          inserted = await this.#store.grants.insert(
            successor,
            grantFingerprint(successor, { includeId: true }),
          );
        } catch (error) {
          if (error instanceof Error && error.name === "GrantIdAlreadyExistsError") {
            throw ClaimApplicationError.replacementSuccessorExists(successorGrantId.value);
          }
          throw error;
        }
        if (inserted.status !== "created") {
          if (inserted.grant.id.equals(successorGrantId)) {
            throw ClaimApplicationError.replacementSuccessorExists(successorGrantId.value);
          }
          if (
            commercialFact !== undefined &&
            inserted.grant.sourceFact?.hasSameDurableIdentity(commercialFact) === true
          ) {
            throw ClaimApplicationError.replacementCommercialFactConflict(
              commercialFact.factId,
              inserted.grant.id.value,
            );
          }
          throw ClaimApplicationError.replacementSuccessorExists(successorGrantId.value);
        }
        await this.#store.claims.insertCoverageTransfer(transfer);
        if (requestedTotal.compare(approvedQuantity) >= 0) {
          let maxEffectiveMs = execution.effectiveAt.getTime();
          for (const recorded of executionsByClaim) {
            if (recorded.lineId !== lineId) continue;
            maxEffectiveMs = Math.max(maxEffectiveMs, recorded.effectiveAt.getTime());
          }
          const settlementAt = new Date(Math.max(maxEffectiveMs, reservation.createdAt.getTime()));
          const finalized = await this.#store.claims.finalizeReservation(
            claimId,
            resolution.revision,
            lineId,
            "consumed",
            {
              actorId,
              reason: `execution ${execution.id} completed line ${lineId}`,
              at: settlementAt,
            },
          );
          if (finalized === null) {
            throw ClaimApplicationError.executionReservationNotFound(
              claimId.value,
              resolution.revision,
              lineId,
            );
          }
        }
        const nextExecutedByLine = new Map(executedByLine);
        nextExecutedByLine.set(lineId, requestedTotal);
        const effectiveLines = resolution.lines.filter((item) => !item.isReject);
        const allComplete =
          effectiveLines.length > 0 &&
          effectiveLines.every((item) => {
            const executed = nextExecutedByLine.get(item.lineId) ?? zero;
            return executed.compare(Decimal.fromDecimal(item.quantity.toDecimal())) >= 0;
          });
        const transitionOptions = {
          at: recordedAt,
          actorId,
          ...(reason !== undefined ? { reason } : {}),
        };
        let updated: WarrantyClaim;
        let mutation: ClaimMutation;
        if (current.status === "approved") {
          updated = allComplete
            ? current.resolve({ ...transitionOptions, immediateExecutionConfirmed: true })
            : current.startExecution(transitionOptions);
          mutation = {
            kind: "transition",
            transition: requireTransition(updated),
          };
        } else if (allComplete) {
          updated = current.resolve(transitionOptions);
          mutation = {
            kind: "transition",
            transition: requireTransition(updated),
          };
        } else {
          updated = current.recordExecution(transitionOptions);
          mutation = { kind: "executionRecorded" };
        }
        await this.#store.claims.update(updated, expectedVersion, mutation);
        await this.#store.outbox.enqueue(buildGrantRegisteredEvent(successor));
        await this.#store.outbox.enqueue(buildCoverageTransferredEvent(transfer));
        await this.#store.outbox.enqueue(
          buildExecutionConfirmedEvent(execution, updated, {
            successorGrantId: successorGrantId.value,
            transferId: transfer.id,
          }),
        );
        if (updated.status === "resolved") {
          await this.#store.outbox.enqueue(
            buildClaimResolvedEvent(updated, resolution.revision, "replacement", execution.id),
          );
        }
        const reservationsAfter = await this.#store.claims.listReservationsByGrant(current.grantId);
        const executionsAfter = [...executionsByGrant, execution];
        const sourceCoverage = grantCoverageToDto(
          grant,
          lifecycle,
          execution.effectiveAt,
          slices,
          reservationsAfter,
          executionsAfter,
        );
        return {
          resultRef: transfer.id,
          result: {
            claim: claimToDto(updated, resolution.revision),
            execution: executionToDto(execution),
            successorGrant: grantToDto(successor),
            transfer: coverageTransferToDto(transfer),
            sourceBalance: sourceCoverage.balance,
          },
        };
      },
      storedReplacementResult,
    );
  }

  async #assertReplacementSuccessorAllowed(
    sourceGrant: WarrantyGrant,
    successorGrantId: GrantId,
  ): Promise<void> {
    const visited = new Set<string>();
    let cursor: GrantId | undefined = sourceGrant.id;
    let node: WarrantyGrant | null = sourceGrant;
    while (cursor !== undefined) {
      if (cursor.equals(successorGrantId)) {
        throw ClaimApplicationError.replacementCycle(sourceGrant.id.value, successorGrantId.value);
      }
      if (visited.has(cursor.value)) break;
      visited.add(cursor.value);
      const previous = node?.replacementProvenance?.previousGrantId;
      if (previous === undefined) break;
      cursor = previous;
      node = await this.#store.grants.findById(previous);
      if (node === null) break;
    }
    const existing = await this.#store.grants.findById(successorGrantId);
    if (existing !== null) {
      throw ClaimApplicationError.replacementSuccessorExists(successorGrantId.value);
    }
  }

  async reviseResolution(input: ReviseResolutionInput): Promise<ClaimResolutionDto> {
    requireCommandObject(input, "reviseResolution");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ResolutionRules.requireActorId(input.actorId);
    const reason = ResolutionRules.requireReason(input.reason);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const explicitRecordedAt = parseRevisionRecordedAt(input.recordedAt, input.at);
    const lines = parseResolutionLines(input.lines);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      actorId,
      reason,
      recordedAt: explicitRecordedAt?.toISOString() ?? null,
      lines: lines.map((line) => resolutionLineFingerprint(line)),
    });

    return this.#runIdempotent(
      REVISE_RESOLUTION,
      idempotencyKey,
      fingerprint,
      async () => {
        const current = await this.#loadForVersion(claimId, expectedVersion);
        if (
          current.status !== "open" &&
          current.status !== "inReview" &&
          current.status !== "approved" &&
          current.status !== "inExecution"
        ) {
          throw ClaimApplicationError.resolutionNotAllowed(claimId.value, current.status);
        }
        const grant = await this.#store.grants.findById(current.grantId);
        if (grant === null) {
          throw ClaimApplicationError.grantNotFound(current.grantId.value);
        }
        const existing = await this.#store.claims.findCurrentResolution(claimId);
        const recordedAt = explicitRecordedAt ?? ResolutionRules.parseRecordedAt(this.#clock.now());
        const revision = ClaimResolution.create({
          claimId,
          revision: (existing?.revision ?? 0) + 1,
          lines,
          actorId,
          reason,
          recordedAt,
          claimQuantity: current.quantity,
          unitSubject: grant.subject.kind === "unit",
        });
        const executions = await this.#store.claims.listExecutionsByClaim(claimId);
        const recordedByLine = sumExecutedByLine(executions);
        const effectiveByLine = sumExecutedByLineAt(executions, recordedAt);
        const reserving = current.status === "approved" || current.status === "inExecution";
        if (reserving && revision.allRejected) {
          throw ClaimApplicationError.effectiveLineRequired(claimId.value);
        }
        assertExecutedLinesPreserved(claimId, revision, executions, recordedByLine);
        const pendingByLine = pendingQuantitiesByLine(revision, effectiveByLine);
        const completionPending = pendingQuantitiesByLine(revision, recordedByLine);
        const effectiveLines = revision.lines.filter((item) => !item.isReject);
        const resolvesOnRevision =
          current.status === "inExecution" &&
          effectiveLines.length > 0 &&
          effectiveLines.every((item) => !completionPending.has(item.lineId));
        const preFinalizedLineIds = new Set(
          effectiveLines
            .filter((item) => !completionPending.has(item.lineId))
            .map((item) => item.lineId),
        );
        let existingReservations: readonly CoverageReservation[] = [];
        if (reserving) {
          existingReservations = await this.#store.claims.listReservationsByGrant(current.grantId);
          await this.#assertReservationFits(
            current,
            grant,
            sumPendingQuantities(pendingByLine),
            recordedAt,
          );
          await this.#store.claims.releaseActiveReservations(claimId, {
            actorId,
            reason,
            at: recordedAt,
          });
        }
        let updated: WarrantyClaim;
        if (resolvesOnRevision) {
          updated = current.resolve({ actorId, at: recordedAt, reason });
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
        } else {
          updated = current.recordResolution({ actorId, at: recordedAt });
          await this.#store.claims.update(updated, expectedVersion, { kind: "resolutionRevised" });
        }
        await this.#store.claims.insertResolutionRevision(revision);
        await this.#store.claims.updateCurrentResolution(claimId, revision.revision);
        if (reserving) {
          await this.#store.claims.insertReservations(
            buildReservations({
              claim: current,
              resolution: revision,
              createdAt: recordedAt,
              executions,
              existingReservations,
              preFinalizedLineIds,
              actorId,
              reason,
            }),
          );
        }
        await this.#store.outbox.enqueue(
          buildResolutionRevisedEvent(updated, revision, executions),
        );
        if (updated.status === "resolved") {
          await this.#store.outbox.enqueue(
            buildClaimResolvedEvent(updated, revision.revision, "resolution-revised"),
          );
        }
        return {
          resultRef: `${claimId.value}:${revision.revision}`,
          result: resolutionToDto(revision),
        };
      },
      storedResolutionResult,
    );
  }

  async addClaimEvidence(input: AddClaimEvidenceInput): Promise<ClaimDto> {
    requireCommandObject(input, "addClaimEvidence");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const documentId = EvidenceRules.requireDocumentId(input.documentId);
    const kind = EvidenceRules.parseKind(input.kind);
    const description = EvidenceRules.optionalDescription(input.description);
    const addedAt =
      input.addedAt === undefined || input.addedAt === null
        ? undefined
        : EvidenceRules.parseAddedAt(input.addedAt);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      documentId,
      kind,
      description: description ?? null,
      actorId,
      addedAt: addedAt?.toISOString() ?? null,
    });

    return this.#runIdempotent(
      ADD_EVIDENCE,
      idempotencyKey,
      fingerprint,
      async () => {
        const current = await this.#loadForVersion(claimId, expectedVersion);
        const resolvedAddedAt = addedAt ?? this.#clock.now();
        const reference = EvidenceReference.create({
          documentId,
          kind,
          ...(description !== undefined ? { description } : {}),
          addedAt: resolvedAddedAt,
          actorId,
        });
        const updated = current.addEvidence(reference);
        await this.#store.claims.update(updated, expectedVersion, {
          kind: "evidenceAdded",
          evidence: reference,
        });
        return { resultRef: updated.id.value, result: await this.#toDto(updated) };
      },
      storedClaimResult,
    );
  }

  async removeClaimEvidence(input: RemoveClaimEvidenceInput): Promise<ClaimDto> {
    requireCommandObject(input, "removeClaimEvidence");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const reason = ClaimRules.requireReason(input.reason);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const documentId = EvidenceRules.requireDocumentId(input.documentId);
    const removedAt =
      input.removedAt === undefined || input.removedAt === null
        ? undefined
        : EvidenceRules.parseRemovedAt(input.removedAt);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      documentId,
      actorId,
      reason,
      removedAt: removedAt?.toISOString() ?? null,
    });

    return this.#runIdempotent(
      REMOVE_EVIDENCE,
      idempotencyKey,
      fingerprint,
      async () => {
        const current = await this.#loadForVersion(claimId, expectedVersion);
        const resolvedRemovedAt = removedAt ?? this.#clock.now();
        const updated = current.removeEvidence(documentId);
        await this.#store.claims.update(updated, expectedVersion, {
          kind: "evidenceRemoved",
          documentId,
          removedAt: resolvedRemovedAt,
          actorId,
          reason,
        });
        return { resultRef: updated.id.value, result: await this.#toDto(updated) };
      },
      storedClaimResult,
    );
  }

  async #transition(
    command: string,
    operation: string,
    target: TransitionTarget,
    input: ClaimTransitionCommandInput,
    guard?: ClaimCancellationGuardInput | undefined,
  ): Promise<ClaimDto> {
    requireCommandObject(input, command);
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const reason = ClaimRules.optionalText(input.reason, () => ClaimError.invalidReason());
    const explicitAt =
      input.at === undefined || input.at === null
        ? undefined
        : ClaimRules.parseTransitionAt(input.at);
    const authorization =
      input.externalAuthorization === undefined || input.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(input.externalAuthorization);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      target,
      actorId,
      reason: reason ?? null,
      at: explicitAt?.toISOString() ?? null,
      externalAuthorization: authorization?.toJSON() ?? null,
      cancellationGuard: guard ?? null,
    });

    return this.#runIdempotent(
      operation,
      idempotencyKey,
      fingerprint,
      async () => {
        const current = await this.#loadForVersion(claimId, expectedVersion);
        const at = explicitAt ?? ClaimRules.parseTransitionAt(this.#clock.now());
        const options = {
          at,
          actorId,
          ...(reason !== undefined ? { reason } : {}),
          ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
          ...(guard !== undefined ? { cancellationGuard: guard } : {}),
        };
        if (target === "approved") {
          const updated = current.approve(options);
          const resolution = await this.#requireEffectiveResolution(claimId);
          const grant = await this.#store.grants.findById(current.grantId);
          if (grant === null) {
            throw ClaimApplicationError.grantNotFound(current.grantId.value);
          }
          await this.#assertReservationFits(current, grant, resolution.effectiveQuantity(), at);
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
          await this.#store.claims.insertReservations(
            buildReservations({
              claim: current,
              resolution,
              createdAt: at,
            }),
          );
          await this.#store.outbox.enqueue(buildClaimApprovedEvent(updated, resolution));
          return { resultRef: updated.id.value, result: await this.#toDto(updated) };
        }
        if (target === "rejected") {
          const updated = current.reject(options);
          const resolution = await this.#requireCurrentResolution(claimId);
          if (!resolution.allRejected) {
            throw ClaimApplicationError.resolutionAllRejectRequired(claimId.value);
          }
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
          await this.#store.outbox.enqueue(buildClaimRejectedEvent(updated, resolution.revision));
          return { resultRef: updated.id.value, result: await this.#toDto(updated) };
        }
        if (target === "inReview") {
          const updated = current.startReview(options);
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
          return { resultRef: updated.id.value, result: await this.#toDto(updated) };
        }
        if (target === "inExecution") {
          const updated = current.startExecution(options);
          await this.#requireEffectiveResolution(claimId);
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
          return { resultRef: updated.id.value, result: await this.#toDto(updated) };
        }
        if (current.status === "inExecution") {
          const executions = await this.#store.claims.listExecutionsByClaim(claimId);
          if (executions.some((execution) => execution.effect !== "preserve")) {
            throw ClaimApplicationError.irreversibleExecutions(claimId.value);
          }
        }
        const updated = current.cancel(options);
        const transition = requireTransition(updated);
        await this.#store.claims.releaseActiveReservations(claimId, {
          actorId,
          reason: reason ?? "claim cancelled",
          at,
        });
        await this.#store.claims.update(updated, expectedVersion, {
          kind: "transition",
          transition,
        });
        await this.#store.outbox.enqueue(buildClaimCancelledEvent(updated));
        return { resultRef: updated.id.value, result: await this.#toDto(updated) };
      },
      storedClaimResult,
    );
  }

  async #requireCurrentResolution(claimId: ClaimId): Promise<ClaimResolution> {
    const resolution = await this.#store.claims.findCurrentResolution(claimId);
    if (resolution === null) {
      throw ClaimApplicationError.resolutionRequired(claimId.value);
    }
    return resolution;
  }

  async #requireEffectiveResolution(claimId: ClaimId): Promise<ClaimResolution> {
    const resolution = await this.#requireCurrentResolution(claimId);
    if (resolution.allRejected) {
      throw ClaimApplicationError.effectiveLineRequired(claimId.value);
    }
    return resolution;
  }

  async #assertReservationFits(
    claim: WarrantyClaim,
    grant: WarrantyGrant,
    requested: Decimal,
    at: Date,
  ): Promise<void> {
    const lifecycle = await this.#store.lifecycle.loadForUpdate(grant.id);
    if (lifecycle.cancellation !== null || grant.historicalState === "annulled") {
      throw ClaimApplicationError.grantCancelled(grant.id.value);
    }
    const slices = await this.#store.lifecycle.listInvoiceSlices(grant.id);
    const executions = await this.#store.claims.listExecutionsByGrant(grant.id);
    const anchored = anchoredEntitlement(grant, lifecycle, slices, claim, executions);
    const reservations = await this.#store.claims.listReservationsByGrant(grant.id);
    const otherReserved = sumOtherCommittedOutstandingReservationsAt(
      reservations,
      at,
      claim.id,
      executions,
    );
    const available = subtractFloorZero(
      subtractFloorZero(
        subtractFloorZero(anchored, sumTerminatedForGrantAt(grant.id, executions, at)),
        sumTransferredForGrantAt(grant.id, executions, at),
      ),
      otherReserved,
    );
    if (requested.compare(available) > 0) {
      throw ClaimApplicationError.insufficientCoverage(
        grant.id.value,
        requested.toDecimal(),
        available.toDecimal(),
      );
    }
  }

  async #toDto(claim: WarrantyClaim): Promise<ClaimDto> {
    const revision = await this.#store.claims.currentResolutionRevision(claim.id);
    return claimToDto(claim, revision ?? undefined);
  }

  async #loadForVersion(claimId: ClaimId, expectedVersion: number): Promise<WarrantyClaim> {
    const claim = await this.#store.claims.findById(claimId);
    if (claim === null) {
      throw ClaimApplicationError.claimNotFound(claimId.value);
    }
    if (claim.version !== expectedVersion) {
      throw ClaimApplicationError.claimVersionConflict(
        claimId.value,
        expectedVersion,
        claim.version,
      );
    }
    return claim;
  }

  async #runIdempotent<T>(
    operation: string,
    key: string,
    fingerprint: string,
    work: () => Promise<{ readonly resultRef: string; readonly result: T }>,
    restore: (result: unknown, operation: string) => T,
  ): Promise<T> {
    return this.#store.run(this.#store.scope, async () => {
      const claim = await this.#store.idempotency.claim({
        scope: this.#store.scope.companyId,
        operation,
        key,
        fingerprint,
      });
      if (claim.status === "replayed") {
        return restore(claim.result, operation);
      }
      const outcome = await work();
      const completed = await this.#store.idempotency.complete({
        scope: this.#store.scope.companyId,
        operation,
        key,
        claimId: claim.claimId,
        resultRef: outcome.resultRef,
        result: outcome.result,
      });
      if (!completed) {
        throw IdempotencyError.inProgress(operation);
      }
      return outcome.result;
    });
  }
}

interface RawClaimEvidence {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt?: Date;
  readonly actorId?: string;
}

function parseEvidenceInputList(value: unknown): readonly RawClaimEvidence[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw ClaimError.invalidEvidence("claim evidence must be a list");
  }
  const items: RawClaimEvidence[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isObject(item)) {
      throw ClaimError.invalidEvidence("claim evidence item must be an object");
    }
    const documentId = EvidenceRules.requireDocumentId(item.documentId);
    const kind = EvidenceRules.parseKind(item.kind);
    const description = EvidenceRules.optionalDescription(item.description);
    const addedAt =
      item.addedAt === undefined || item.addedAt === null
        ? undefined
        : EvidenceRules.parseAddedAt(item.addedAt);
    const itemActorId =
      item.actorId === undefined || item.actorId === null
        ? undefined
        : EvidenceRules.requireActorId(item.actorId);
    if (seen.has(documentId)) {
      throw ClaimError.duplicateEvidence(documentId);
    }
    seen.add(documentId);
    items.push({
      documentId,
      kind,
      ...(description !== undefined ? { description } : {}),
      ...(addedAt !== undefined ? { addedAt } : {}),
      ...(itemActorId !== undefined ? { actorId: itemActorId } : {}),
    });
  }
  return Object.freeze(items);
}

function materializeEvidence(
  items: readonly RawClaimEvidence[],
  openedAt: Date,
  actorId: string,
): readonly EvidenceReference[] {
  return Object.freeze(
    items.map((item) =>
      EvidenceReference.create({
        documentId: item.documentId,
        kind: item.kind,
        ...(item.description !== undefined ? { description: item.description } : {}),
        addedAt: item.addedAt ?? openedAt,
        actorId: item.actorId ?? actorId,
      }),
    ),
  );
}

function parseResolutionLines(value: unknown): readonly ResolutionLine[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ResolutionError.invalidLines();
  }
  const lines: ResolutionLine[] = [];
  for (const [index, item] of value.entries()) {
    if (!isObject(item)) {
      throw ResolutionError.invalidLines("resolution line must be an object");
    }
    const lineId =
      item.lineId === undefined || item.lineId === null
        ? String(index + 1)
        : ResolutionRules.requireLineId(item.lineId);
    lines.push(
      ResolutionLine.create({
        lineId,
        kind: item.kind,
        quantity: item.quantity,
        ...(item.effect !== undefined ? { effect: item.effect } : {}),
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(item.notes !== undefined ? { notes: item.notes } : {}),
      }),
    );
  }
  ResolutionRules.assertUniqueLineIds(lines);
  return Object.freeze(lines.toSorted((left, right) => compareText(left.lineId, right.lineId)));
}

function resolutionLineFingerprint(line: ResolutionLine): Record<string, unknown> {
  return {
    lineId: line.lineId,
    kind: line.kind,
    quantity: normalizeDecimal(line.quantity.toDecimal()),
    effect: line.effect,
    description: line.description ?? null,
    notes: line.notes ?? null,
  };
}

function parseRevisionRecordedAt(recordedAt: unknown, at: unknown): Date | undefined {
  const hasRecordedAt = recordedAt !== undefined && recordedAt !== null;
  const hasAt = at !== undefined && at !== null;
  if (hasRecordedAt && hasAt) {
    const left = ResolutionRules.parseRecordedAt(recordedAt);
    const right = ResolutionRules.parseRecordedAt(at);
    if (left.getTime() !== right.getTime()) {
      throw ClaimApplicationError.invalidCommand(
        "recordedAt and at must match when both are supplied",
      );
    }
    return left;
  }
  if (hasRecordedAt) {
    return ResolutionRules.parseRecordedAt(recordedAt);
  }
  if (hasAt) {
    return ResolutionRules.parseRecordedAt(at);
  }
  return undefined;
}

function parseExecutionOccurredAt(occurredAt: unknown, executionDate: unknown): Date {
  const hasOccurredAt = occurredAt !== undefined && occurredAt !== null;
  const hasExecutionDate = executionDate !== undefined && executionDate !== null;
  if (!hasOccurredAt && !hasExecutionDate) {
    throw ClaimApplicationError.invalidCommand(
      "confirmExecution requires occurredAt or executionDate",
    );
  }
  if (hasOccurredAt && hasExecutionDate) {
    const left = ExecutionRules.parseOccurredAt(occurredAt);
    const right = ExecutionRules.parseOccurredAt(executionDate);
    if (left.getTime() !== right.getTime()) {
      throw ClaimApplicationError.invalidCommand(
        "occurredAt and executionDate must match when both are supplied",
      );
    }
    return left;
  }
  return ExecutionRules.parseOccurredAt(hasOccurredAt ? occurredAt : executionDate);
}

function parseExecutionRecordedAt(recordedAt: unknown, at: unknown): Date | undefined {
  const hasRecordedAt = recordedAt !== undefined && recordedAt !== null;
  const hasAt = at !== undefined && at !== null;
  if (hasRecordedAt && hasAt) {
    const left = ExecutionRules.parseRecordedAt(recordedAt);
    const right = ExecutionRules.parseRecordedAt(at);
    if (left.getTime() !== right.getTime()) {
      throw ClaimApplicationError.invalidCommand(
        "recordedAt and at must match when both are supplied",
      );
    }
    return left;
  }
  if (hasRecordedAt) {
    return ExecutionRules.parseRecordedAt(recordedAt);
  }
  if (hasAt) {
    return ExecutionRules.parseRecordedAt(at);
  }
  return undefined;
}

function sumExecutedByLine(executions: readonly WarrantyExecution[]): Map<string, Decimal> {
  const byLine = new Map<string, Decimal>();
  for (const execution of executions) {
    const current = byLine.get(execution.lineId) ?? Decimal.fromDecimal("0");
    byLine.set(execution.lineId, current.add(Decimal.fromDecimal(execution.quantity.toDecimal())));
  }
  return byLine;
}

function sumExecutedByLineAt(
  executions: readonly WarrantyExecution[],
  at: Date,
): Map<string, Decimal> {
  const byLine = new Map<string, Decimal>();
  for (const execution of executions) {
    if (!executionKnownAt(execution, at)) continue;
    const current = byLine.get(execution.lineId) ?? Decimal.fromDecimal("0");
    byLine.set(execution.lineId, current.add(Decimal.fromDecimal(execution.quantity.toDecimal())));
  }
  return byLine;
}

function existingFutureCommitmentsByLine(
  reservations: readonly CoverageReservation[],
  claimId: ClaimId,
  executions: readonly WarrantyExecution[],
  at: Date,
): Map<string, Decimal> {
  const byLine = new Map<string, Decimal>();
  const atMs = at.getTime();
  for (const reservation of reservations) {
    if (!reservation.claimId.equals(claimId)) continue;
    if (reservation.status === "active") continue;
    const releasedAt = reservation.releasedAt;
    if (releasedAt === undefined || releasedAt.getTime() <= atMs) continue;
    const current = byLine.get(reservation.lineId) ?? Decimal.fromDecimal("0");
    byLine.set(
      reservation.lineId,
      current.add(outstandingReservationQuantityAt(reservation, executions, at)),
    );
  }
  return byLine;
}

function assertExecutedLinesPreserved(
  claimId: ClaimId,
  resolution: ClaimResolution,
  executions: readonly WarrantyExecution[],
  executedByLine: ReadonlyMap<string, Decimal>,
): void {
  const zero = Decimal.fromDecimal("0");
  const linesById = new Map(resolution.lines.map((line) => [line.lineId, line]));
  for (const [lineId, executed] of executedByLine) {
    if (executed.compare(zero) <= 0) continue;
    const nextLine = linesById.get(lineId);
    if (nextLine === undefined) {
      throw ClaimApplicationError.executedLineMissing(claimId.value, lineId);
    }
    for (const execution of executions) {
      if (execution.lineId !== lineId) continue;
      if (nextLine.kind !== execution.kind || nextLine.effect !== execution.effect) {
        throw ClaimApplicationError.executedLineChanged(claimId.value, lineId);
      }
    }
    if (Decimal.fromDecimal(nextLine.quantity.toDecimal()).compare(executed) < 0) {
      throw ClaimApplicationError.executedQuantityReduced(
        claimId.value,
        lineId,
        executed.toDecimal(),
        nextLine.quantity.toDecimal(),
      );
    }
  }
}

function pendingQuantitiesByLine(
  resolution: ClaimResolution,
  executedByLine: ReadonlyMap<string, Decimal>,
): ReadonlyMap<string, Decimal> {
  const zero = Decimal.fromDecimal("0");
  const pending = new Map<string, Decimal>();
  for (const line of resolution.lines) {
    if (line.isReject) continue;
    const executed = executedByLine.get(line.lineId) ?? zero;
    const remaining = Decimal.fromDecimal(line.quantity.toDecimal()).subtract(executed);
    if (remaining.compare(zero) > 0) {
      pending.set(line.lineId, remaining);
    }
  }
  return pending;
}

function sumPendingQuantities(pendingByLine: ReadonlyMap<string, Decimal>): Decimal {
  let total = Decimal.fromDecimal("0");
  for (const pending of pendingByLine.values()) {
    total = total.add(pending);
  }
  return total;
}

interface BuildReservationsInput {
  readonly claim: WarrantyClaim;
  readonly resolution: ClaimResolution;
  readonly createdAt: Date;
  readonly executions?: readonly WarrantyExecution[];
  readonly existingReservations?: readonly CoverageReservation[];
  readonly preFinalizedLineIds?: ReadonlySet<string>;
  readonly actorId?: string;
  readonly reason?: string;
}

function buildReservations(input: BuildReservationsInput): readonly CoverageReservation[] {
  const { claim, resolution, createdAt } = input;
  const executions = input.executions ?? [];
  const existingReservations = input.existingReservations ?? [];
  const executedByLine = sumExecutedByLineAt(executions, createdAt);
  const existingOutstandingByLine = existingFutureCommitmentsByLine(
    existingReservations,
    claim.id,
    executions,
    createdAt,
  );
  const pendingByLine = pendingQuantitiesByLine(resolution, executedByLine);
  const zero = Decimal.fromDecimal("0");
  const reservations: CoverageReservation[] = [];
  for (const line of resolution.lines) {
    const pending = pendingByLine.get(line.lineId);
    if (pending === undefined) continue;
    const existing = existingOutstandingByLine.get(line.lineId) ?? zero;
    const missing = pending.subtract(existing);
    if (missing.compare(zero) <= 0) continue;
    const effective = executedByLine.get(line.lineId) ?? zero;
    const baseline = effective.add(existing);
    const base = {
      grantId: claim.grantId,
      claimId: claim.id,
      revision: resolution.revision,
      lineId: line.lineId,
      quantity: missing.toDecimal(),
      executedBaseline: baseline.toDecimal(),
      createdAt,
    };
    if (input.preFinalizedLineIds?.has(line.lineId) === true) {
      let settlementMs = createdAt.getTime();
      for (const execution of executions) {
        if (!execution.claimId.equals(claim.id)) continue;
        if (!execution.grantId.equals(claim.grantId)) continue;
        if (execution.lineId !== line.lineId) continue;
        settlementMs = Math.max(settlementMs, execution.effectiveAt.getTime());
      }
      reservations.push(
        CoverageReservation.create({
          ...base,
          status: line.effect === "terminate" ? "consumed" : "released",
          releasedAt: new Date(settlementMs),
          releasedActorId: input.actorId,
          releaseReason: input.reason,
        }),
      );
    } else {
      reservations.push(CoverageReservation.create({ ...base, status: "active" }));
    }
  }
  return Object.freeze(reservations);
}

function anchoredEntitlement(
  grant: WarrantyGrant,
  lifecycle: GrantLifecycle,
  slices: readonly GrantInvoiceSliceFact[],
  claim: WarrantyClaim,
  executions: readonly WarrantyExecution[] = [],
): Decimal {
  if (grant.historicalState === "annulled" || lifecycle.cancellation !== null) {
    throw ClaimApplicationError.grantCancelled(grant.id.value);
  }
  const atOpened = resolveCoverageState(grant, lifecycle, claim.openedAt, slices, executions);
  if (atOpened.status === "cancelled") {
    throw ClaimApplicationError.grantCancelled(grant.id.value);
  }
  if (atOpened.status === "pending") {
    throw ClaimApplicationError.grantNotActive(grant.id.value, atOpened.pendingReason);
  }
  if (atOpened.status === "expired") {
    if (claim.externalAuthorization === undefined) {
      throw ClaimApplicationError.externalAuthorizationRequired(grant.id.value);
    }
    return expiredAuthorizedGrossCoverage(grant, slices, atOpened, claim.openedAt);
  }
  return Decimal.fromDecimal(
    grantCoverageToDto(grant, lifecycle, claim.openedAt, slices, [], []).balance.available,
  );
}

function requireTransition(updated: WarrantyClaim) {
  const transition = updated.history.at(-1);
  if (transition === undefined) {
    throw ClaimApplicationError.invalidCommand("claim transition history was not appended");
  }
  return transition;
}

/**
 * Cobertura historica bruta de un reclamo tardio autorizado: para `startsOn: invoice` suma solo los
 * slices efectivamente facturados dentro de la vigencia (`occurredAt <= endsAt` efectivo y
 * `recordedAt <= openedAt`), sin reutilizar solo el bloque activo al vencimiento; una unidad cuenta
 * 1 si existe algun slice. Las garantias no-invoice usan la cantidad otorgada. Una sucesora por
 * reemplazo solo conserva la cantidad otorgada si su ventana de continuidad fue valida y no vacia;
 * una ventana vacia o invalida (`endsAt <= startsAt`) no otorga cobertura historica. No descuenta
 * terminaciones: quien compara capacidad resta las terminaciones globales efectivas al compromiso.
 */
function expiredAuthorizedGrossCoverage(
  grant: WarrantyGrant,
  slices: readonly GrantInvoiceSliceFact[],
  state: DerivedGrantState,
  openedAt: Date,
): Decimal {
  if (grant.origin === "replacement") {
    const startsAt = state.startsAt;
    const endsAt = state.endsAt;
    if (startsAt === undefined || endsAt === undefined || endsAt.getTime() <= startsAt.getTime()) {
      return Decimal.fromDecimal("0");
    }
    return Decimal.fromDecimal(grant.subject.quantity.toDecimal());
  }
  if (grant.startsOn !== "invoice") {
    return Decimal.fromDecimal(grant.subject.quantity.toDecimal());
  }
  const endsAt = state.endsAt;
  if (endsAt === undefined) {
    return Decimal.fromDecimal("0");
  }
  const openedMs = openedAt.getTime();
  const endsMs = endsAt.getTime();
  const historicalSlices = slices.filter(
    (slice) => slice.recordedAt.getTime() <= openedMs && slice.occurredAt.getTime() <= endsMs,
  );
  if (grant.subject.kind === "unit") {
    return Decimal.fromDecimal(historicalSlices.length > 0 ? "1" : "0");
  }
  let total = Decimal.fromDecimal("0");
  for (const slice of historicalSlices) {
    if (slice.quantity === undefined) continue;
    total = total.add(Decimal.fromDecimal(slice.quantity.toDecimal()));
  }
  return total;
}

function parseCancellationGuard(value: unknown): ClaimCancellationGuardInput | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isObject(value)) {
    throw ClaimApplicationError.invalidCommand("cancellationGuard must be an object");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.nothingIrreversible !== "boolean" ||
    typeof record.pendingReleased !== "boolean"
  ) {
    throw ClaimApplicationError.invalidCommand(
      "cancellationGuard requires boolean nothingIrreversible and pendingReleased",
    );
  }
  return {
    nothingIrreversible: record.nothingIrreversible,
    pendingReleased: record.pendingReleased,
  };
}

function parseCommercialFact(value: unknown): GrantSourceFact {
  if (!isObject(value)) {
    throw ClaimApplicationError.invalidCommand("commercialFact must be an object");
  }
  if (value.producer === undefined || value.factKind === undefined || value.factId === undefined) {
    throw ClaimApplicationError.invalidCommand(
      "commercialFact requires producer, factKind and factId",
    );
  }
  try {
    return GrantSourceFact.create({
      producer: value.producer,
      factKind: value.factKind,
      factId: value.factId,
      ...(value.sourceDocumentId !== undefined ? { sourceDocumentId: value.sourceDocumentId } : {}),
      ...(value.sourceLineId !== undefined ? { sourceLineId: value.sourceLineId } : {}),
      ...(value.unitId !== undefined ? { unitId: value.unitId } : {}),
    });
  } catch (error) {
    throw ClaimApplicationError.invalidCommand(
      error instanceof Error ? error.message : "invalid commercialFact",
    );
  }
}

function parseSuccessorSubject(
  value: unknown,
  transferredQuantity: Quantity,
  claimId: string,
): WarrantySubject {
  if (!isObject(value)) {
    throw ClaimApplicationError.replacementSubjectMismatch(
      claimId,
      "successorSubject must be an object",
    );
  }
  try {
    const sellableId = SellableId.from(value.sellableId);
    const physicalReferences = parseSuccessorPhysicalReferences(value.physicalReferences, claimId);
    if (value.kind === "quantity") {
      if (typeof value.quantity !== "string") {
        throw ClaimApplicationError.replacementSubjectMismatch(
          claimId,
          "quantity subject requires a decimal quantity",
        );
      }
      const quantity = Quantity.fromDecimal(value.quantity);
      if (!quantity.equals(transferredQuantity)) {
        throw ClaimApplicationError.replacementSubjectMismatch(
          claimId,
          "quantity subject quantity must equal the transferred quantity",
        );
      }
      return WarrantySubject.quantity({ sellableId, quantity, physicalReferences });
    }
    if (value.kind === "unit") {
      if (value.quantity !== undefined && value.quantity !== null) {
        if (typeof value.quantity !== "string") {
          throw ClaimApplicationError.replacementSubjectMismatch(
            claimId,
            "unit subject has an implicit quantity of one",
          );
        }
        const supplied = Quantity.fromDecimal(value.quantity);
        if (!supplied.isOne) {
          throw ClaimApplicationError.replacementSubjectMismatch(
            claimId,
            "unit subject has an implicit quantity of one",
          );
        }
      }
      return WarrantySubject.unit({
        sellableId,
        unitId: UnitId.from(value.unitId),
        physicalReferences,
      });
    }
    throw ClaimApplicationError.replacementSubjectMismatch(
      claimId,
      "kind must be quantity or unit",
    );
  } catch (error) {
    if (error instanceof ClaimApplicationError) throw error;
    throw ClaimApplicationError.replacementSubjectMismatch(
      claimId,
      error instanceof Error ? error.message : "invalid successor subject",
    );
  }
}

function parseSuccessorPhysicalReferences(
  value: unknown,
  claimId: string,
): readonly PhysicalReference[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw ClaimApplicationError.replacementSubjectMismatch(
      claimId,
      "physicalReferences must be a list",
    );
  }
  return value.map((item) => PhysicalReference.from(item));
}

function successorSubjectFingerprint(subject: WarrantySubject): Record<string, unknown> {
  return {
    kind: subject.kind,
    sellableId: subject.sellableId.value,
    quantity: normalizeDecimal(subject.quantity.toDecimal()),
    ...(subject.unitId !== undefined ? { unitId: subject.unitId.value } : {}),
    physicalReferences: subject.physicalReferences.map((reference) => reference.toJSON()),
  };
}

interface ParsedReplacementContinuity {
  readonly startsAt?: Date;
  readonly endsAt?: Date;
  readonly actorId?: string;
  readonly reason?: string;
  readonly term?: { readonly length?: unknown; readonly unit?: unknown };
}

function parseReplacementContinuity(
  value: unknown,
  fallback: Record<string, unknown> = {},
): ParsedReplacementContinuity {
  if (value !== undefined && value !== null && !isObject(value)) {
    throw ClaimApplicationError.invalidCommand("continuity must be an object");
  }
  const source = isObject(value) ? value : {};
  const raw = {
    ...fallback,
    ...source,
  } as Partial<ReplacementContinuityInput> & Record<string, unknown>;
  const startsAt =
    raw.startsAt === undefined || raw.startsAt === null
      ? undefined
      : CoverageTransferRules.parseSuccessorStartsAt(raw.startsAt);
  const endsAt =
    raw.endsAt === undefined || raw.endsAt === null
      ? undefined
      : CoverageTransferRules.parseSuccessorEndsAt(raw.endsAt);
  const actorId = parseOptionalContinuityText(raw.actorId, "continuity actorId");
  const reason = parseOptionalContinuityText(raw.reason, "continuity reason");
  let term: ParsedReplacementContinuity["term"];
  if (raw.term !== undefined && raw.term !== null) {
    if (!isObject(raw.term)) {
      throw ClaimApplicationError.invalidCommand("continuity term must be an object");
    }
    term = {
      length: raw.term.length,
      unit: raw.term.unit,
    };
  }
  return {
    ...(startsAt !== undefined ? { startsAt } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(actorId !== undefined ? { actorId } : {}),
    ...(reason !== undefined ? { reason } : {}),
    ...(term !== undefined ? { term } : {}),
  };
}

function parseOptionalContinuityText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw ClaimApplicationError.invalidCommand(`${field} must be a non-empty string`);
  }
  return value;
}

interface ReplacementContinuityPlan {
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly actorId: string;
  readonly reason?: string;
}

function planReplacementContinuity(args: {
  readonly claimId: string;
  readonly grant: WarrantyGrant;
  readonly policy: WarrantyGrant["snapshot"]["replacementPolicy"];
  readonly occurredAt: Date;
  readonly sourceEndsAt: Date | undefined;
  readonly continuity: ParsedReplacementContinuity;
  readonly actorId: string;
  readonly reason: string | undefined;
}): ReplacementContinuityPlan {
  const { grant, policy, occurredAt, continuity } = args;
  if (policy !== "manual") {
    const overrides = suppliedContinuityOverrides(continuity);
    if (overrides.length > 0) {
      throw ClaimApplicationError.replacementContinuityOverrideNotAllowed(
        args.claimId,
        policy,
        overrides,
      );
    }
  }
  if (policy === "remaining") {
    if (args.sourceEndsAt === undefined) {
      throw ClaimApplicationError.replacementContinuityRequired(
        args.claimId,
        "original effective endsAt",
      );
    }
    return {
      startsAt: occurredAt,
      endsAt: args.sourceEndsAt,
      actorId: args.actorId,
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
    };
  }
  if (policy === "restart") {
    // El reinicio contractual corre desde la entrega real; la disponibilidad efectiva espera al
    // instante de transferencia (max occurredAt/recordedAt) en la capa de cobertura.
    return {
      startsAt: occurredAt,
      endsAt: grant.snapshot.term.endsAt(occurredAt),
      actorId: args.actorId,
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
    };
  }
  if (continuity.startsAt === undefined) {
    throw ClaimApplicationError.replacementContinuityRequired(args.claimId, "startsAt");
  }
  if (continuity.term !== undefined) {
    if (
      continuity.term.length !== grant.snapshot.term.length ||
      continuity.term.unit !== grant.snapshot.term.unit
    ) {
      throw ClaimApplicationError.replacementContinuityRequired(
        args.claimId,
        "term matching the frozen snapshot term",
      );
    }
  }
  const endsAt =
    continuity.endsAt ??
    (continuity.term !== undefined ? grant.snapshot.term.endsAt(continuity.startsAt) : undefined);
  if (endsAt === undefined) {
    throw ClaimApplicationError.replacementContinuityRequired(args.claimId, "endsAt");
  }
  const actorId = continuity.actorId ?? args.actorId;
  const reason = continuity.reason ?? args.reason;
  if (reason === undefined) {
    throw ClaimApplicationError.replacementContinuityRequired(args.claimId, "reason");
  }
  return {
    startsAt: continuity.startsAt,
    endsAt,
    actorId,
    reason,
  };
}

function suppliedContinuityOverrides(continuity: ParsedReplacementContinuity): readonly string[] {
  const fields: string[] = [];
  if (continuity.startsAt !== undefined) fields.push("startsAt");
  if (continuity.endsAt !== undefined) fields.push("endsAt");
  if (continuity.term !== undefined) fields.push("term");
  if (continuity.actorId !== undefined) fields.push("actorId");
  if (continuity.reason !== undefined) fields.push("reason");
  return fields;
}

function storedReplacementResult(result: unknown, operation: string): ReplacementResultDto {
  if (
    !isObject(result) ||
    !isObject(result.claim) ||
    !isObject(result.execution) ||
    !isObject(result.successorGrant) ||
    !isObject(result.transfer) ||
    !isObject(result.sourceBalance)
  ) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return JSON.parse(JSON.stringify(result)) as ReplacementResultDto;
}

function storedClaimResult(result: unknown, operation: string): ClaimDto {
  if (!isObject(result) || typeof result.id !== "string" || typeof result.status !== "string") {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return JSON.parse(JSON.stringify(result)) as ClaimDto;
}

function storedResolutionResult(result: unknown, operation: string): ClaimResolutionDto {
  if (
    !isObject(result) ||
    typeof result.claimId !== "string" ||
    typeof result.revision !== "number" ||
    !Array.isArray(result.lines) ||
    typeof result.recordedAt !== "string"
  ) {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return JSON.parse(JSON.stringify(result)) as ClaimResolutionDto;
}

function claimFingerprint(payload: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(payload));
}

function requireCommandObject(value: unknown, command: string): void {
  if (!isObject(value)) {
    throw ClaimApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw ClaimApplicationError.invalidCommand("idempotencyKey must be a non-empty string");
  }
  return value;
}

function requireExpectedVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw ClaimApplicationError.invalidCommand(
      "expectedVersion must be an integer greater than or equal to 1",
    );
  }
  return value;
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
