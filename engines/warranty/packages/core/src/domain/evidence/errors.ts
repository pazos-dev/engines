import { DomainError } from "../shared/index.js";

/** Errores de la evidencia externa referenciada por documento opaco. */
export class EvidenceError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidReference(message = "evidence reference must be a valid object"): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceReferenceError");
  }

  static invalidDocumentId(
    message = "evidence documentId must be a non-empty string",
  ): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceDocumentIdError");
  }

  static invalidKind(message = "evidence kind is not supported"): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceKindError");
  }

  static invalidDescription(
    message = "evidence description must be a non-empty string when present",
  ): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceDescriptionError");
  }

  static invalidAddedAt(message = "evidence addedAt must be a valid UTC instant"): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceAddedAtError");
  }

  static invalidActorId(message = "evidence actorId must be a non-empty string"): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceActorIdError");
  }

  static invalidRemovedAt(
    message = "evidence removedAt must be a valid UTC instant",
  ): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceRemovedAtError");
  }

  static invalidRemovalReason(
    message = "evidence removal reason must be a non-empty string",
  ): EvidenceError {
    return new EvidenceError(message, "InvalidEvidenceRemovalReasonError");
  }
}
