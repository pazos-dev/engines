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

  static executionNotAllowed(claimId: string, status: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} in status ${status} cannot confirm executions`,
      "ClaimExecutionNotAllowedError",
    );
  }

  static executionLineNotFound(
    claimId: string,
    lineId: string,
    revision: number,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} resolution revision ${revision} has no line ${lineId}`,
      "ClaimExecutionLineNotFoundError",
    );
  }

  static rejectExecutionNotAllowed(claimId: string, lineId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} is rejected and has no execution`,
      "ClaimExecutionRejectLineError",
    );
  }

  static replacementDeferred(claimId: string, lineId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} is a replacement and requires confirmReplacement`,
      "ClaimReplacementDeferredError",
    );
  }

  static executionOverQuantity(
    claimId: string,
    lineId: string,
    requested: string,
    approved: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} execution quantity ${requested} exceeds approved quantity ${approved}`,
      "ClaimExecutionOverQuantityError",
    );
  }

  static executionUnitQuantity(claimId: string, lineId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} is a unit subject and requires quantity 1`,
      "ClaimExecutionUnitQuantityError",
    );
  }

  static irreversibleExecutions(claimId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} has irreversible confirmed executions and cannot be cancelled`,
      "ClaimIrreversibleExecutionError",
    );
  }

  static executedLineMissing(claimId: string, lineId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} cannot remove line ${lineId} because it has confirmed executions`,
      "ClaimExecutedLineMissingError",
    );
  }

  static executedLineChanged(claimId: string, lineId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} cannot change kind or effect of executed line ${lineId}`,
      "ClaimExecutedLineChangedError",
    );
  }

  static executedQuantityReduced(
    claimId: string,
    lineId: string,
    executed: string,
    requested: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} quantity ${requested} is lower than executed quantity ${executed}`,
      "ClaimExecutedQuantityReducedError",
    );
  }

  static executionReservationNotFound(
    claimId: string,
    revision: number,
    lineId: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} revision ${revision} line ${lineId} has no active reservation to finalize`,
      "ClaimExecutionReservationNotFoundError",
    );
  }

  static replacementLineRequired(
    claimId: string,
    lineId: string,
    kind: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} line ${lineId} kind ${kind} is not a replacement line`,
      "ClaimReplacementLineRequiredError",
    );
  }

  static replacementSuccessorExists(successorGrantId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `replacement successor grant ${successorGrantId} already exists`,
      "ClaimReplacementSuccessorExistsError",
    );
  }

  static replacementCycle(sourceGrantId: string, successorGrantId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `replacement successor grant ${successorGrantId} cannot repeat source grant ${sourceGrantId} or its ancestors`,
      "ClaimReplacementCycleError",
    );
  }

  static replacementContinuityRequired(claimId: string, field: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} manual replacement continuity requires ${field}`,
      "ClaimReplacementContinuityRequiredError",
    );
  }

  static replacementContinuityOverrideNotAllowed(
    claimId: string,
    policy: string,
    fields: readonly string[],
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} ${policy} replacement continuity does not accept caller-supplied ` +
        fields.join(", "),
      "ClaimReplacementContinuityOverrideNotAllowedError",
    );
  }

  static replacementGrantTerminal(grantId: string, status: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `grant ${grantId} is in terminal status ${status} and cannot transfer replacement coverage`,
      "ClaimReplacementGrantTerminalError",
    );
  }

  static replacementSubjectMismatch(claimId: string, message: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `claim ${claimId} replacement successor subject is invalid: ${message}`,
      "ClaimReplacementSubjectMismatchError",
    );
  }

  static coverageTransferExecutionNotFound(executionId: string): ClaimApplicationError {
    return new ClaimApplicationError(
      `coverage transfer execution ${executionId} was not found`,
      "ClaimCoverageTransferExecutionNotFoundError",
    );
  }

  static replacementCommercialFactConflict(
    factId: string,
    existingGrantId: string,
  ): ClaimApplicationError {
    return new ClaimApplicationError(
      `replacement commercial fact ${factId} is already registered by grant ${existingGrantId}`,
      "ClaimReplacementCommercialFactConflictError",
    );
  }
}
