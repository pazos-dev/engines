import { DomainError } from "../shared/index.js";

/** Errores de ejecuciones de reclamo: identidad, referencia opaca, linea y efectos. */
export class ExecutionError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidExecution(message = "execution must be a valid object"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionError");
  }

  static invalidId(message = "execution id must be a non-empty string"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionIdError");
  }

  static invalidGrantId(message = "execution grantId must be a GrantId"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionGrantIdError");
  }

  static invalidClaimId(message = "execution claimId must be a ClaimId"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionClaimIdError");
  }

  static invalidRevision(
    message = "execution revision must be an integer greater than or equal to 1",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionRevisionError");
  }

  static invalidLineId(message = "execution lineId must be a non-empty string"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionLineIdError");
  }

  static invalidKind(message = "execution kind is not supported"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionKindError");
  }

  static invalidEffect(message = "execution effect is not supported"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionEffectError");
  }

  static effectNotAllowed(kind: string, effect: string): ExecutionError {
    return new ExecutionError(
      `execution kind ${kind} does not allow effect ${effect}`,
      "ExecutionEffectNotAllowedError",
    );
  }

  static rejectNotExecutable(
    message = "reject resolution lines cannot have executions",
  ): ExecutionError {
    return new ExecutionError(message, "ExecutionRejectLineError");
  }

  static replacementDeferred(
    message = "replacement execution requires confirmReplacement",
  ): ExecutionError {
    return new ExecutionError(message, "ExecutionReplacementDeferredError");
  }

  static invalidQuantity(
    message = "execution quantity must be positive and exact",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionQuantityError");
  }

  static invalidReference(
    message = "execution reference requires non-empty source, resourceType and resourceId",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionReferenceError");
  }

  static referenceContractViolation(
    kind: string,
    source: string,
    resourceType: string,
    expectedSource: string,
    expectedResourceType: string,
  ): ExecutionError {
    return new ExecutionError(
      `execution kind ${kind} requires reference ${expectedSource}:${expectedResourceType}, ` +
        `got ${source}:${resourceType}`,
      "ExecutionReferenceContractError",
    );
  }

  static invalidOccurredAt(
    message = "execution occurredAt must be a valid UTC instant",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionOccurredAtError");
  }

  static invalidRecordedAt(
    message = "execution recordedAt must be a valid UTC instant",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionRecordedAtError");
  }

  static invalidActorId(message = "execution actorId must be a non-empty string"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionActorIdError");
  }

  static invalidProcess(message = "execution process must be a non-empty string"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionProcessError");
  }

  static duplicateId(id: string): ExecutionError {
    return new ExecutionError(`execution ${id} already exists`, "ExecutionDuplicateIdError");
  }

  static referenceConflict(reference: {
    readonly source: string;
    readonly resourceType: string;
    readonly resourceId: string;
  }): ExecutionError {
    return new ExecutionError(
      `execution reference ${reference.source}:${reference.resourceType}:${reference.resourceId} ` +
        "was already confirmed",
      "ExecutionReferenceConflictError",
    );
  }

  static factConflict(executionId: string): ExecutionError {
    return new ExecutionError(
      `execution ${executionId} was already confirmed with a different payload or reference`,
      "ExecutionFactConflictError",
    );
  }
}
