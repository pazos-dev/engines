import { DomainError } from "../shared/errors/index.js";

/** Errores de un ingreso: las cosas recibidas juntas. */
export class IntakeError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "intake id must be a non-empty string"): IntakeError {
    return new IntakeError(message, "InvalidIntakeError");
  }

  static invalidReceipt(message = "intake needs when and by whom it was received"): IntakeError {
    return new IntakeError(message, "InvalidIntakeReceiptError");
  }
}
