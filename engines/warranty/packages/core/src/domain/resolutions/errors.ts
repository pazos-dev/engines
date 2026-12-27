import { DomainError } from "../shared/index.js";

/** Errores del modelo de resolucion del reclamo: lineas, efectos, revisiones y cantidades. */
export class ResolutionError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidResolution(message = "claim resolution must be a valid object"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionError");
  }

  static invalidLines(message = "resolution lines must be a non-empty list"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLinesError");
  }

  static invalidClaimId(message = "resolution claimId must be a ClaimId"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionClaimIdError");
  }

  static invalidRevision(
    message = "resolution revision must be an integer greater than or equal to 1",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionRevisionError");
  }

  static duplicateRevision(claimId: string, revision: number): ResolutionError {
    return new ResolutionError(
      `claim ${claimId} already has resolution revision ${revision}`,
      "DuplicateResolutionRevisionError",
    );
  }

  static invalidActorId(
    message = "resolution actorId must be a non-empty string",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionActorIdError");
  }

  static invalidReason(message = "resolution reason must be a non-empty string"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionReasonError");
  }

  static invalidRecordedAt(
    message = "resolution recordedAt must be a valid UTC instant",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionRecordedAtError");
  }

  static invalidLine(message = "resolution line must be a valid object"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLineError");
  }

  static invalidLineId(message = "resolution lineId must be a non-empty string"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLineIdError");
  }

  static duplicateLineId(lineId: string): ResolutionError {
    return new ResolutionError(
      `resolution line ${lineId} is duplicated within the revision`,
      "DuplicateResolutionLineIdError",
    );
  }

  static invalidLineKind(message = "resolution line kind is not supported"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLineKindError");
  }

  static invalidEffect(message = "resolution line effect is not supported"): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionEffectError");
  }

  static effectNotAllowed(kind: string, effect: string): ResolutionError {
    return new ResolutionError(
      `resolution line kind ${kind} does not allow effect ${effect}`,
      "ResolutionEffectNotAllowedError",
    );
  }

  static invalidQuantity(
    message = "resolution line quantity must be positive and exact",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionQuantityError");
  }

  static missingLineDescription(kind: string): ResolutionError {
    return new ResolutionError(
      `resolution line kind ${kind} requires a non-empty description`,
      "ResolutionLineDescriptionRequiredError",
    );
  }

  static invalidDescription(
    message = "resolution line description must be a non-empty string",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLineDescriptionError");
  }

  static invalidNotes(
    message = "resolution line notes must be a non-empty string when present",
  ): ResolutionError {
    return new ResolutionError(message, "InvalidResolutionLineNotesError");
  }

  static quantitySumMismatch(expected: string, actual: string): ResolutionError {
    return new ResolutionError(
      `resolution lines sum ${actual} does not match claim quantity ${expected}`,
      "ResolutionQuantitySumMismatchError",
    );
  }

  static unitSubjectLineRequired(): ResolutionError {
    return new ResolutionError(
      "unit claim resolution requires exactly one line with quantity 1",
      "ResolutionUnitSubjectLineError",
    );
  }
}
