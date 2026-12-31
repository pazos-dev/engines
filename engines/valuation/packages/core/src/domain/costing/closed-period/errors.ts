import { DomainError } from "../../shared/index.js";

/** Errores del periodo cerrado y de los ajustes que caen dentro de el. */
export class ClosedPeriodError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidClosedPeriod(message = "closed period is invalid"): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodError");
  }

  static invalidWindow(
    message = "closed period startsAt must be earlier than endsAt",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodWindowError");
  }

  static invalidStartsAt(
    message = "closed period startsAt must be a valid UTC instant",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodStartsAtError");
  }

  static invalidEndsAt(
    message = "closed period endsAt must be a valid UTC instant",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodEndsAtError");
  }

  static invalidClosedAt(
    message = "closed period closedAt must be a valid UTC instant",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodClosedAtError");
  }

  static invalidInstant(
    message = "closed period instant must be a valid UTC instant",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodInstantError");
  }

  static invalidList(message = "closed periods must be a list of ClosedPeriod"): ClosedPeriodError {
    return new ClosedPeriodError(message, "InvalidClosedPeriodsError");
  }

  static adjustmentInClosedPeriod(
    message = "cost adjustment falls inside a closed period",
  ): ClosedPeriodError {
    return new ClosedPeriodError(message, "CostAdjustmentClosedPeriodError");
  }
}
