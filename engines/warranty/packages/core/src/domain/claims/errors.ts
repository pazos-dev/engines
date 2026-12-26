import { DomainError } from "../shared/index.js";

/** Errores del reclamo de garantia, sus transiciones, evidencia y autorizacion externa. */
export class ClaimError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidClaim(message = "claim must be a valid object"): ClaimError {
    return new ClaimError(message, "InvalidClaimError");
  }

  static invalidId(message = "claim id must be a ClaimId"): ClaimError {
    return new ClaimError(message, "InvalidClaimIdError");
  }

  static invalidGrantId(message = "claim grantId must be a GrantId"): ClaimError {
    return new ClaimError(message, "InvalidClaimGrantIdError");
  }

  static invalidCounterpartyId(
    message = "claim counterpartyId must be a CounterpartyId",
  ): ClaimError {
    return new ClaimError(message, "InvalidClaimCounterpartyIdError");
  }

  static invalidQuantity(message = "claim quantity must be positive and exact"): ClaimError {
    return new ClaimError(message, "InvalidClaimQuantityError");
  }

  static invalidDescription(message = "claim description must be a non-empty string"): ClaimError {
    return new ClaimError(message, "InvalidClaimDescriptionError");
  }

  static invalidActorId(message = "claim actorId must be a non-empty string"): ClaimError {
    return new ClaimError(message, "InvalidClaimActorIdError");
  }

  static invalidOpenedAt(message = "claim openedAt must be a valid UTC instant"): ClaimError {
    return new ClaimError(message, "InvalidClaimOpenedAtError");
  }

  static invalidInstant(message = "claim instant must be a valid UTC instant"): ClaimError {
    return new ClaimError(message, "InvalidClaimInstantError");
  }

  static invalidReason(message = "claim reason must be a non-empty string"): ClaimError {
    return new ClaimError(message, "InvalidClaimReasonError");
  }

  static invalidClosedAt(message = "claim closedAt must be a valid UTC instant"): ClaimError {
    return new ClaimError(message, "InvalidClaimClosedAtError");
  }

  static invalidVersion(
    message = "claim version must be an integer greater than or equal to 1",
  ): ClaimError {
    return new ClaimError(message, "InvalidClaimVersionError");
  }

  static invalidStatus(message = "claim status is not supported"): ClaimError {
    return new ClaimError(message, "InvalidClaimStatusError");
  }

  static invalidTransition(previousStatus: string, newStatus: string): ClaimError {
    return new ClaimError(
      `claim transition from ${previousStatus} to ${newStatus} is not allowed`,
      "InvalidClaimTransitionError",
    );
  }

  static terminalState(status: string): ClaimError {
    return new ClaimError(
      `terminal claim in status ${status} cannot be changed or reopened`,
      "ClaimTerminalStateError",
    );
  }

  static invalidHistory(message = "claim history must be a list of ClaimTransition"): ClaimError {
    return new ClaimError(message, "InvalidClaimHistoryError");
  }

  static invalidEvidence(
    message = "claim evidence must be a list of EvidenceReference",
  ): ClaimError {
    return new ClaimError(message, "InvalidClaimEvidenceError");
  }

  static duplicateEvidence(documentId: string): ClaimError {
    return new ClaimError(
      `claim already references evidence document ${documentId}`,
      "DuplicateClaimEvidenceError",
    );
  }

  static evidenceNotFound(documentId: string): ClaimError {
    return new ClaimError(
      `claim evidence document ${documentId} was not found`,
      "ClaimEvidenceNotFoundError",
    );
  }

  static invalidExternalAuthorization(
    message = "claim external authorization is invalid",
  ): ClaimError {
    return new ClaimError(message, "InvalidClaimExternalAuthorizationError");
  }

  static authorizationEvidenceNotFound(documentId: string): ClaimError {
    return new ClaimError(
      `claim external authorization requires evidence document ${documentId} on the claim`,
      "ClaimAuthorizationEvidenceNotFoundError",
    );
  }

  static immediateExecutionConfirmationRequired(): ClaimError {
    return new ClaimError(
      "resolving an approved claim requires explicit immediate execution confirmation",
      "ClaimImmediateExecutionConfirmationRequiredError",
    );
  }

  static compensationRequired(): ClaimError {
    return new ClaimError(
      "cancelling an in-execution claim requires proof that nothing irreversible occurred " +
        "and that all pending work was released; otherwise audited compensation is required",
      "ClaimCompensationRequiredError",
    );
  }
}
