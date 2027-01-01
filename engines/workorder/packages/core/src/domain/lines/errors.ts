import { DomainError } from "../shared/errors/index.js";
import type { LineStatus } from "./rules.js";

/** Errores de una linea de trabajo y de su maquina de estados. */
export class LineError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "line id must be a non-empty string"): LineError {
    return new LineError(message, "InvalidLineIdError");
  }

  static invalidDescription(message = "line description must be a non-empty string"): LineError {
    return new LineError(message, "InvalidLineDescriptionError");
  }

  static invalidQuantity(message = "line quantity must be a positive Decimal"): LineError {
    return new LineError(message, "InvalidLineQuantityError");
  }

  static invalidInstant(message = "hold instants must be valid and never go back"): LineError {
    return new LineError(message, "InvalidLineInstantError");
  }

  static invalidService(message = "line service needs ids and a snapshot name"): LineError {
    return new LineError(message, "InvalidLineServiceError");
  }

  static invalidTemplate(
    message = "a copied line needs a template id, a version and positive estimated minutes",
  ): LineError {
    return new LineError(message, "InvalidLineTemplateError");
  }

  static invalidScope(
    message = "a scope change needs description, quantity, service or materials",
  ): LineError {
    return new LineError(message, "InvalidLineScopeError");
  }

  static exceedsTarget(message = "executions cannot exceed the line quantity"): LineError {
    return new LineError(message, "ExecutionExceedsTargetError");
  }

  static targetNotReached(
    message = "a line is done only when its executions reach the quantity",
  ): LineError {
    return new LineError(message, "TargetNotReachedError");
  }

  static targetBelowExecuted(
    message = "the quantity cannot be less than what was executed",
  ): LineError {
    return new LineError(message, "TargetBelowExecutedError");
  }

  static invalidStep(message = "line steps need unique ids and a label"): LineError {
    return new LineError(message, "InvalidLineStepError");
  }

  static unknownStep(message = "line has no step with that id"): LineError {
    return new LineError(message, "UnknownLineStepError");
  }

  static invalidAssignee(message = "assignees must be unique non-empty actor ids"): LineError {
    return new LineError(message, "InvalidLineAssigneeError");
  }

  static reasonRequired(message = "holding or cancelling a line needs a reason"): LineError {
    return new LineError(message, "LineReasonError");
  }

  static invalidTransition(from: LineStatus, action: string): LineError {
    return new LineError(`cannot ${action} a ${from} line`, "InvalidLineTransitionError");
  }

  static requiresReopening(
    message = "the scope of a done line only changes in a reopened order",
  ): LineError {
    return new LineError(message, "LineRequiresReopeningError");
  }
}
