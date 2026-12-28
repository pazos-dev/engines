import { DomainError } from "../shared/index.js";

/** Errores de las garantias otorgadas o recibidas y de su evidencia asociada. */
export class GrantError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidGrant(message = "grant must be a valid object"): GrantError {
    return new GrantError(message, "InvalidGrantError");
  }

  static invalidSubject(message = "grant subject is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantSubjectError");
  }

  static invalidOrigin(
    message = "grant origin must be billing, manual, replacement or import",
  ): GrantError {
    return new GrantError(message, "InvalidGrantOriginError");
  }

  static invalidSourceFact(message = "grant source fact is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantSourceFactError");
  }

  static invalidSnapshot(message = "grant snapshot is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantSnapshotError");
  }

  static invalidRecordedAt(message = "grant recordedAt must be a valid UTC instant"): GrantError {
    return new GrantError(message, "InvalidGrantRecordedAtError");
  }

  static invalidOccurredAt(message = "grant occurredAt must be a valid UTC instant"): GrantError {
    return new GrantError(message, "InvalidGrantOccurredAtError");
  }

  static invalidStartsAt(message = "grant startsAt must be a valid UTC instant"): GrantError {
    return new GrantError(message, "InvalidGrantStartsAtError");
  }

  static invalidEndsAt(message = "grant endsAt is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantEndsAtError");
  }

  static invalidActorId(message = "grant actorId must be a non-empty string"): GrantError {
    return new GrantError(message, "InvalidGrantActorIdError");
  }

  static invalidReplacementProvenance(
    message = "replacement grant provenance is invalid",
  ): GrantError {
    return new GrantError(message, "InvalidGrantReplacementProvenanceError");
  }

  static replacementCycle(
    message = "replacement grant provenance cannot form a cycle",
  ): GrantError {
    return new GrantError(message, "GrantReplacementCycleError");
  }

  static invalidReplacementDates(message = "replacement grant dates are invalid"): GrantError {
    return new GrantError(message, "InvalidGrantReplacementDatesError");
  }

  static invalidReason(message = "grant reason must be a non-empty string"): GrantError {
    return new GrantError(message, "InvalidGrantReasonError");
  }

  static invalidHistoricalState(message = "grant historical state is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantHistoricalStateError");
  }

  static unverifiedHistoricalFact(
    message = "expired or annulled historical grants require a verified historical fact",
  ): GrantError {
    return new GrantError(message, "GrantHistoricalFactNotVerifiedError");
  }

  static invalidEvidence(
    message = "grant evidence must be a list of EvidenceReference",
  ): GrantError {
    return new GrantError(message, "InvalidGrantEvidenceError");
  }

  static duplicateEvidence(documentId: string): GrantError {
    return new GrantError(
      `grant already references evidence document ${documentId}`,
      "DuplicateGrantEvidenceError",
    );
  }

  static invalidLifecycle(message = "grant lifecycle fact is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantLifecycleError");
  }

  static invalidStatus(
    message = "grant status must be pending, active, expired, cancelled, terminated or replaced",
  ): GrantError {
    return new GrantError(message, "InvalidGrantStatusError");
  }

  static invalidInstant(message = "grant instant must be a valid UTC instant"): GrantError {
    return new GrantError(message, "InvalidGrantInstantError");
  }

  static invalidActivationTrigger(
    message = "grant activation trigger must match the grant startsOn",
  ): GrantError {
    return new GrantError(message, "InvalidGrantActivationTriggerError");
  }

  static pendingReasonRequired(
    message = "pending activation requires a non-empty pendingReason",
  ): GrantError {
    return new GrantError(message, "GrantPendingReasonRequiredError");
  }

  static invalidPendingReason(message = "grant pendingReason is invalid"): GrantError {
    return new GrantError(message, "InvalidGrantPendingReasonError");
  }

  static activationConflict(
    message = "grant is already activated with a different fact or date",
  ): GrantError {
    return new GrantError(message, "GrantActivationConflictError");
  }

  static cancelledGrant(message = "cancelled grant cannot be changed"): GrantError {
    return new GrantError(message, "GrantCancelledError");
  }

  static expiredGrant(
    message = "expired historical grant cannot be activated without an authorized date correction",
  ): GrantError {
    return new GrantError(message, "GrantExpiredError");
  }

  static alreadyCancelled(message = "grant is already cancelled"): GrantError {
    return new GrantError(message, "GrantAlreadyCancelledError");
  }

  static activeReservations(grantId: string): GrantError {
    return new GrantError(
      `grant ${grantId} has active or committed coverage reservations and cannot be cancelled`,
      "GrantCancellationBlockedByReservationsError",
    );
  }

  static irreversibleExecutions(grantId: string): GrantError {
    return new GrantError(
      `grant ${grantId} has confirmed irreversible coverage executions and cannot be cancelled`,
      "GrantCancellationBlockedByExecutionsError",
    );
  }

  static redundantDateCorrection(
    message = "grant date correction does not change the effective dates",
  ): GrantError {
    return new GrantError(message, "RedundantGrantDateCorrectionError");
  }

  static dateCorrectionRequiresDates(
    message = "grant date correction requires an already effective start date",
  ): GrantError {
    return new GrantError(message, "GrantDateCorrectionRequiresDatesError");
  }

  static dateCorrectionOutOfOrder(
    message = "date corrections must be recorded after previous corrections",
  ): GrantError {
    return new GrantError(message, "GrantDateCorrectionOutOfOrderError");
  }

  static evidenceNotFound(documentId: string): GrantError {
    return new GrantError(
      `grant evidence document ${documentId} was not found`,
      "GrantEvidenceNotFoundError",
    );
  }
}
