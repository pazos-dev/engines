import { DomainError } from "../shared/errors/index.js";

/** Errores de salidas, destinos y origen encadenado. */
export class OutputError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "output id must be a non-empty string"): OutputError {
    return new OutputError(message, "InvalidOutputIdError");
  }

  static invalid(
    message = "an output needs a kind, a label, a description, valid identifiers, attributes, origin items and, with them, whether it replaces them",
  ): OutputError {
    return new OutputError(message, "InvalidOutputError");
  }

  static invalidDestination(message = "unknown destination"): OutputError {
    return new OutputError(message, "InvalidDestinationError");
  }

  static invalidOrigin(message = "an origin needs an order id and an output id"): OutputError {
    return new OutputError(message, "InvalidOutputOriginError");
  }
}
