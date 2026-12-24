import { DomainError } from "./domain-error.js";

/** Errores de una referencia fisica opaca opcional. */
export class PhysicalReferenceError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidShape(
    message = "physical reference must be an object with type and value",
  ): PhysicalReferenceError {
    return new PhysicalReferenceError(message, "InvalidPhysicalReferenceError");
  }

  static invalidType(
    message = "physical reference type must be a non-empty string",
  ): PhysicalReferenceError {
    return new PhysicalReferenceError(message, "InvalidPhysicalReferenceTypeError");
  }

  static invalidValue(
    message = "physical reference value must be a non-empty string",
  ): PhysicalReferenceError {
    return new PhysicalReferenceError(message, "InvalidPhysicalReferenceValueError");
  }
}
