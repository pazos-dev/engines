import { DomainError } from "../shared/errors/index.js";

/** Errores de los cronometros y cargas de tiempo. */
export class TimeEntryError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "time entry id must be a non-empty string"): TimeEntryError {
    return new TimeEntryError(message, "InvalidTimeEntryIdError");
  }

  static invalid(message = "a time entry needs a technician and an actor"): TimeEntryError {
    return new TimeEntryError(message, "InvalidTimeEntryError");
  }

  static invalidPeriod(
    message = "periods must be valid, ordered, end after they start and not be in the future",
  ): TimeEntryError {
    return new TimeEntryError(message, "InvalidTimePeriodError");
  }

  static invalidTransition(status: string, action: string): TimeEntryError {
    return new TimeEntryError(
      `cannot ${action} a ${status} time entry`,
      "InvalidTimeTransitionError",
    );
  }

  static notStopped(message = "only a stopped time entry is corrected"): TimeEntryError {
    return new TimeEntryError(message, "TimeEntryNotStoppedError");
  }

  static reasonRequired(message = "a time correction needs a reason"): TimeEntryError {
    return new TimeEntryError(message, "TimeCorrectionReasonError");
  }

  static invalidStoredState(message = "invalid stored time entry"): TimeEntryError {
    return new TimeEntryError(message, "InvalidStoredTimeEntryError");
  }

  static lineNotTimeable(
    message = "a done or cancelled line takes no running time",
  ): TimeEntryError {
    return new TimeEntryError(message, "LineNotTimeableError");
  }

  static staleVersion(expected: number, current: number): TimeEntryError {
    return new TimeEntryError(
      `expected time entry version ${expected} but it is ${current}`,
      "StaleTimeEntryVersionError",
    );
  }

  /** El repositorio rechazo el cambio y no informa la version que gano. */
  static lostChange(expected: number): TimeEntryError {
    return new TimeEntryError(
      `time entry version ${expected} is no longer current`,
      "StaleTimeEntryVersionError",
    );
  }
}
