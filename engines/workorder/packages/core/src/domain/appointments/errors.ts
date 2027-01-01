import { DomainError } from "../shared/errors/index.js";

/** Errores de la agenda de turnos. */
export class AppointmentError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "appointment id must be a non-empty string"): AppointmentError {
    return new AppointmentError(message, "InvalidAppointmentIdError");
  }

  static invalid(
    message = "an appointment needs a technician, a place and an actor",
  ): AppointmentError {
    return new AppointmentError(message, "InvalidAppointmentError");
  }

  static invalidPeriod(
    message = "an appointment needs valid instants and from earlier than to",
  ): AppointmentError {
    return new AppointmentError(message, "InvalidAppointmentPeriodError");
  }

  static notScheduled(status: string, action: string): AppointmentError {
    return new AppointmentError(
      `cannot ${action} a ${status} appointment`,
      "AppointmentNotScheduledError",
    );
  }

  static reasonRequired(message = "cancelling an appointment needs a reason"): AppointmentError {
    return new AppointmentError(message, "AppointmentReasonError");
  }

  static overlap(
    message = "the technician already has an appointment in that period",
  ): AppointmentError {
    return new AppointmentError(message, "OverlappingAppointmentError");
  }

  static invalidStoredState(message = "invalid stored appointment"): AppointmentError {
    return new AppointmentError(message, "InvalidStoredAppointmentError");
  }

  static staleVersion(expected: number, current: number): AppointmentError {
    return new AppointmentError(
      `expected appointment version ${expected} but it is ${current}`,
      "StaleAppointmentVersionError",
    );
  }

  /** El repositorio rechazo el cambio y no informa la version que gano. */
  static lostChange(expected: number): AppointmentError {
    return new AppointmentError(
      `appointment version ${expected} is no longer current`,
      "StaleAppointmentVersionError",
    );
  }
}
