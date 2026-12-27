import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion de reclamos: ausencia, conflicto de version y apertura no vigente. */
export class ClaimApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidCommand(message: string): ClaimApplicationError {
    return new ClaimApplicationError(message, "InvalidClaimCommandError");
  }

  static invalidQuery(message: string): ClaimApplicationError {
    return new ClaimApplicationError(message, "InvalidClaimQueryError");
  }

  static claimNotFound(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(`claim ${claimId} was not found`, "ClaimNotFoundError");
  }

  static claimAlreadyExists(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(`claim ${claimId} already exists`, "ClaimAlreadyExistsError");
  }

  static claimVersionConflict(
    claimId: string,
    expectedVersion: number,
    actualVersion?: number,
  ): ClaimApplicationError {
    const detail = actualVersion === undefined ? "" : ` (current version ${actualVersion})`;
    return new ClaimApplicationError(
      `claim ${claimId} version ${expectedVersion} is stale${detail}`,
      "ClaimVersionConflictError",
    );
  }

  static grantNotFound(grantId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `grant ${grantId} was not found for claim opening`,
      "ClaimGrantNotFoundError",
    );
  }

  static grantNotActive(grantId: string, reason?: string): ClaimApplicationError {
    const detail = reason === undefined ? "" : ` (${reason})`;
    return new ClaimApplicationError(
      `grant ${grantId} is not active at the claim opening instant${detail}`,
      "ClaimGrantNotActiveError",
    );
  }

  static grantCancelled(grantId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `grant ${grantId} is cancelled or annulled and cannot receive claims`,
      "ClaimGrantCancelledError",
    );
  }

  static counterpartyMismatch(
    grantId: string,
    expectedCounterpartyId: string,
    actualCounterpartyId: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim counterparty ${actualCounterpartyId} does not match grant ${grantId} ` +
        `counterparty ${expectedCounterpartyId}`,
      "ClaimCounterpartyMismatchError",
    );
  }

  static externalAuthorizationRequired(grantId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `grant ${grantId} is expired; opening a late claim requires external authorization`,
      "ClaimExternalAuthorizationRequiredError",
    );
  }

  static insufficientCoverage(
    grantId: string,
    requested: string,
    available: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim quantity ${requested} exceeds available coverage ${available} for grant ${grantId}`,
      "ClaimInsufficientCoverageError",
    );
  }

  static resolutionRequired(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} requires a current resolution`,
      "ClaimResolutionRequiredError",
    );
  }

  static resolutionAllRejectRequired(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} can only be rejected when all resolution lines are reject`,
      "ClaimResolutionAllRejectRequiredError",
    );
  }

  static effectiveLineRequired(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} requires a resolution with at least one effective line`,
      "ClaimEffectiveLineRequiredError",
    );
  }

  static resolutionNotAllowed(claimId: string, status: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} in status ${status} cannot revise its resolution`,
      "ClaimResolutionNotAllowedError",
    );
  }

  static reservationConflict(
    claimId: string,
    revision: number,
    lineId: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} revision ${revision} line ${lineId} already has a reservation`,
      "ClaimReservationConflictError",
    );
  }
}
