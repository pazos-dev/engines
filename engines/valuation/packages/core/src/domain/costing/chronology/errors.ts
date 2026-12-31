import { DomainError } from "../../shared/index.js";

/** Errores de la linea de tiempo de movimientos de un articulo y deposito. */
export class MovementChronologyError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static retroactive(
    message = "movement occurredAt cannot be earlier than the last movement of the article and warehouse",
  ): MovementChronologyError {
    return new MovementChronologyError(message, "RetroactiveMovementDateError");
  }

  static invalidInstant(
    message = "movement instant must be a valid UTC instant",
  ): MovementChronologyError {
    return new MovementChronologyError(message, "InvalidMovementInstantError");
  }
}
