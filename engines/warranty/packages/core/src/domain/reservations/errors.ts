import { DomainError } from "../shared/index.js";

/** Errores de reservas de cobertura: identidad, cantidad, estado, auditoria y liberacion. */
export class CoverageError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidReservation(
    message = "coverage reservation must be a valid object",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationError");
  }

  static invalidGrantId(message = "reservation grantId must be a GrantId"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationGrantIdError");
  }

  static invalidClaimId(message = "reservation claimId must be a ClaimId"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationClaimIdError");
  }

  static invalidRevision(
    message = "reservation revision must be an integer greater than or equal to 1",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationRevisionError");
  }

  static invalidLineId(message = "reservation lineId must be a non-empty string"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationLineIdError");
  }

  static invalidQuantity(
    message = "reservation quantity must be positive and exact",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationQuantityError");
  }

  static invalidExecutedBaseline(
    message = "reservation executedBaseline must be a non-negative exact decimal",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationExecutedBaselineError");
  }

  static invalidStatus(message = "reservation status is not supported"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationStatusError");
  }

  static invalidCreatedAt(
    message = "reservation createdAt must be a valid UTC instant",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationCreatedAtError");
  }

  static invalidReleasedAt(
    message = "reservation releasedAt must be a valid UTC instant",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationReleasedAtError");
  }

  static invalidAt(message = "reservation instant must be a valid UTC instant"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationAtError");
  }

  static invalidReleaseTime(
    message = "reservation release time must not precede its creation instant",
  ): CoverageError {
    return new CoverageError(message, "CoverageReservationInvalidReleaseTimeError");
  }

  static invalidAuditState(
    message = "reservation release audit must match its status",
  ): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationAuditError");
  }

  static invalidActorId(message = "reservation actorId must be a non-empty string"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationActorIdError");
  }

  static invalidReason(message = "reservation reason must be a non-empty string"): CoverageError {
    return new CoverageError(message, "InvalidCoverageReservationReasonError");
  }

  static releaseNotAllowed(status: string): CoverageError {
    return new CoverageError(
      `coverage reservation in status ${status} cannot be released`,
      "CoverageReservationReleaseNotAllowedError",
    );
  }

  static consumeNotAllowed(status: string): CoverageError {
    return new CoverageError(
      `coverage reservation in status ${status} cannot be consumed`,
      "CoverageReservationConsumeNotAllowedError",
    );
  }
}
