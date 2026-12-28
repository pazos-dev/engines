import { DomainError } from "../shared/index.js";

/** Errores de transferencias de cobertura por reemplazo. */
export class CoverageTransferError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidTransfer(
    message = "coverage transfer must be a valid object",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferError");
  }

  static invalidId(
    message = "coverage transfer id must be a non-empty string",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferIdError");
  }

  static invalidGrantId(message = "coverage transfer grant ids must be GrantId"): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferGrantIdError");
  }

  static invalidClaimId(message = "coverage transfer claimId must be a ClaimId"): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferClaimIdError");
  }

  static invalidRevision(
    message = "coverage transfer revision must be an integer greater than or equal to 1",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferRevisionError");
  }

  static invalidLineId(
    message = "coverage transfer lineId must be a non-empty string",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferLineIdError");
  }

  static invalidExecutionId(
    message = "coverage transfer executionId must be a non-empty string",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferExecutionIdError");
  }

  static invalidQuantity(
    message = "coverage transfer quantity must be positive and exact",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferQuantityError");
  }

  static invalidOccurredAt(
    message = "coverage transfer occurredAt must be a valid UTC instant",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferOccurredAtError");
  }

  static invalidRecordedAt(
    message = "coverage transfer recordedAt must be a valid UTC instant",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferRecordedAtError");
  }

  static invalidPolicy(
    message = "coverage transfer continuityPolicy must be remaining, restart or manual",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferPolicyError");
  }

  static invalidActorId(
    message = "coverage transfer actorId must be a non-empty string",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferActorIdError");
  }

  static invalidReason(
    message = "coverage transfer reason must be a non-empty string",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferReasonError");
  }

  static invalidReference(
    message = "coverage transfer reference requires host:replacement-delivery",
  ): CoverageTransferError {
    return new CoverageTransferError(message, "InvalidCoverageTransferReferenceError");
  }

  static invalidPeriod(message = "coverage transfer period is not a valid positive interval"): CoverageTransferError {
    return new CoverageTransferError(message, "CoverageTransferInvalidPeriodError");
  }

  static duplicateTransfer(id: string): CoverageTransferError {
    return new CoverageTransferError(
      `coverage transfer ${id} already exists`,
      "CoverageTransferDuplicateIdError",
    );
  }

  static successorConflict(successorGrantId: string): CoverageTransferError {
    return new CoverageTransferError(
      `successor grant ${successorGrantId} already has a coverage transfer`,
      "CoverageTransferSuccessorConflictError",
    );
  }

  static executionConflict(executionId: string): CoverageTransferError {
    return new CoverageTransferError(
      `execution ${executionId} already has a coverage transfer`,
      "CoverageTransferExecutionConflictError",
    );
  }

  static referenceConflict(reference: {
    readonly source: string;
    readonly resourceType: string;
    readonly resourceId: string;
  }): CoverageTransferError {
    return new CoverageTransferError(
      `coverage transfer reference ${reference.source}:${reference.resourceType}:${reference.resourceId} ` +
        "was already confirmed",
      "CoverageTransferReferenceConflictError",
    );
  }
}
