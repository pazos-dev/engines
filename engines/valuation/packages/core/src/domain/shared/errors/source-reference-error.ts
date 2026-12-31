import { DomainError } from "./domain-error.js";

/** Errores de la referencia opaca de origen de un costo o movimiento. */
export class SourceReferenceError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(
    message = "source reference must be an object with kind and referenceId",
  ): SourceReferenceError {
    return new SourceReferenceError(message, "InvalidSourceReferenceError");
  }

  static invalidKind(
    message = "source reference kind must be purchase, movement or manual",
  ): SourceReferenceError {
    return new SourceReferenceError(message, "InvalidSourceReferenceKindError");
  }

  static invalidReferenceId(
    message = "source reference referenceId must be a non-empty string",
  ): SourceReferenceError {
    return new SourceReferenceError(message, "InvalidSourceReferenceIdError");
  }
}
