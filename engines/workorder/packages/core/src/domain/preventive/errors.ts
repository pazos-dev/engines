import { DomainError } from "../shared/errors/index.js";

/** Errores de los planes de mantenimiento preventivo. */
export class PreventivePlanError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "preventive plan id must be a non-empty string"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPreventivePlanIdError");
  }

  static invalidName(message = "preventive plan name cannot be blank"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPreventivePlanNameError");
  }

  static invalidTrigger(
    message = "a plan needs a calendar or a usage trigger",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPreventiveTriggerError");
  }

  static invalidCalendar(
    message = "a calendar needs a date, a positive interval and day or month",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidCalendarTriggerError");
  }

  static invalidTimeZone(message = "unknown time zone"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidTimeZoneError");
  }

  static invalidUsage(
    message = "a usage trigger needs a unit, a positive interval and a non-negative start",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidUsageTriggerError");
  }

  static invalidPromiseDelay(
    message = "promiseAfterMinutes must be a positive integer within range",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPromiseDelayError");
  }

  static invalidReading(message = "a usage reading cannot be negative"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidUsageReadingError");
  }

  static readingBelowLast(
    message = "a usage reading cannot be lower than the last one",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "UsageReadingBelowLastError");
  }

  static usageCountOutOfRange(
    message = "the reading crosses more thresholds than can be counted",
  ): PreventivePlanError {
    return new PreventivePlanError(message, "UsageCountOutOfRangeError");
  }

  static usageNotTracked(message = "the plan has no usage trigger"): PreventivePlanError {
    return new PreventivePlanError(message, "UsageNotTrackedError");
  }

  static usageUnitChanged(message = "the usage unit of a plan cannot change"): PreventivePlanError {
    return new PreventivePlanError(message, "UsageUnitChangedError");
  }

  static invalidActor(message = "actorId must be a non-empty string"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPreventiveActorError");
  }

  static invalidInstant(message = "preventive instants must be valid"): PreventivePlanError {
    return new PreventivePlanError(message, "InvalidPreventiveInstantError");
  }

  static inactive(message = "a deactivated plan cannot change"): PreventivePlanError {
    return new PreventivePlanError(message, "InactivePreventivePlanError");
  }

  static staleVersion(expected: number, current: number): PreventivePlanError {
    return new PreventivePlanError(
      `expected plan version ${expected} but it is ${current}`,
      "StalePreventivePlanVersionError",
    );
  }

  /** El repositorio rechazo el cambio y no informa la version que gano. */
  static lostChange(expected: number): PreventivePlanError {
    return new PreventivePlanError(
      `plan version ${expected} is no longer current`,
      "StalePreventivePlanVersionError",
    );
  }

  static occurrenceTaken(message = "the occurrence already has an order"): PreventivePlanError {
    return new PreventivePlanError(message, "PreventiveOccurrenceTakenError");
  }
}
