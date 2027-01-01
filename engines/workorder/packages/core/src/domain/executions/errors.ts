import { DomainError } from "../shared/errors/index.js";

/** Errores de una ejecucion. */
export class ExecutionError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "execution id must be a non-empty string"): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionIdError");
  }

  static invalid(
    message = "an execution needs a positive Decimal quantity, a valid date and an actor",
  ): ExecutionError {
    return new ExecutionError(message, "InvalidExecutionError");
  }
}
