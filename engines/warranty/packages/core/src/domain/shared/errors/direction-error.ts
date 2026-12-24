import { DomainError } from "./domain-error.js";

/** Errores de la direccion de una garantia: otorgada o recibida. */
export class DirectionError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "direction must be issued or received"): DirectionError {
    return new DirectionError(message, "InvalidDirectionError");
  }
}
