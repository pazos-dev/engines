import { Decimal } from "@pazos-dev/money";
import {
  ClaimError,
  ClaimExternalAuthorization,
  ClaimId,
  ClaimResolution,
  ClaimRules,
  CounterpartyId,
  CoverageReservation,
  EvidenceReference,
  EvidenceRules,
  ExecutionError,
  ExecutionReference,
  ExecutionRules,
  GrantId,
  ResolutionError,
  ResolutionLine,
  ResolutionRules,
  WarrantyClaim,
  WarrantyExecution,
} from "../../domain/index.js";
import type {
  DerivedGrantState,
  EvidenceKind,
  GrantLifecycle,
  WarrantyGrant,
} from "../../domain/index.js";
import { grantCoverageToDto, resolveCoverageState } from "../grants/index.js";
import type { GrantInvoiceSliceFact, WarrantyGrantStore } from "../grants/index.js";
import {
  executionKnownAt,
  outstandingReservationQuantityAt,
  sumTerminatedForGrantAt,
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
  OpenClaimInput,
  RemoveClaimEvidenceInput,
  ReviseResolutionInput,
  StartExecutionInput,
} from "./dto.js";
import { claimToDto, resolutionToDto } from "./mappers.js";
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
        const atOpened = resolveCoverageState(grant, lifecycle, openedAt, slices);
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
          subtractFloorZero(anchored, sumTerminatedForGrantAt(grant.id, executions, openedAt)),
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
        return {
          resultRef: updated.id.value,
          result: claimToDto(updated, resolution.revision),
        };
      },
      storedClaimResult,
    );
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
        if (resolvesOnRevision) {
          const updated = current.resolve({ actorId, at: recordedAt, reason });
          await this.#store.claims.update(updated, expectedVersion, {
            kind: "transition",
            transition: requireTransition(updated),
          });
        } else {
          const updated = current.recordResolution({ actorId, at: recordedAt });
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
    const anchored = anchoredEntitlement(grant, lifecycle, slices, claim);
    const reservations = await this.#store.claims.listReservationsByGrant(grant.id);
    const otherReserved = sumOtherCommittedOutstandingReservationsAt(
      reservations,
      at,
      claim.id,
      executions,
    );
    const available = subtractFloorZero(
      subtractFloorZero(anchored, sumTerminatedForGrantAt(grant.id, executions, at)),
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
): Decimal {
  if (grant.historicalState === "annulled" || lifecycle.cancellation !== null) {
    throw ClaimApplicationError.grantCancelled(grant.id.value);
  }
  const atOpened = resolveCoverageState(grant, lifecycle, claim.openedAt, slices);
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
 * 1 si existe algun slice. Las garantias no-invoice usan la cantidad otorgada. No descuenta
 * terminaciones: quien compara capacidad resta las terminaciones globales efectivas al compromiso.
 */
function expiredAuthorizedGrossCoverage(
  grant: WarrantyGrant,
  slices: readonly GrantInvoiceSliceFact[],
  state: DerivedGrantState,
  openedAt: Date,
): Decimal {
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
