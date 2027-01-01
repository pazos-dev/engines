import { ApplicationError } from "../shared/index.js";

/** Errores de los casos de uso de ordenes e ingresos. */
export class WorkOrderApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static actorRequired(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "every change needs the actorId of the company scope",
      "ActorRequiredError",
    );
  }

  static orderNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the order does not exist", "OrderNotFoundError");
  }

  static intakeNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the intake does not exist", "IntakeNotFoundError");
  }

  static noteNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the order has no such note", "NoteNotFoundError");
  }

  static templateNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the template does not exist", "TemplateNotFoundError");
  }

  static timeEntryNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the time entry does not exist", "TimeEntryNotFoundError");
  }

  static appointmentNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the appointment does not exist",
      "AppointmentNotFoundError",
    );
  }

  static preventivePlanNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the preventive plan does not exist",
      "PreventivePlanNotFoundError",
    );
  }

  static executionConflict(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the execution id was already used with different data",
      "ExecutionFactConflictError",
    );
  }

  static materialFactConflict(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the material fact id was already used with different data",
      "MaterialFactConflictError",
    );
  }

  static originalNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the original order does not exist",
      "OriginalOrderNotFoundError",
    );
  }

  static originNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the origin is not an output of another order of the company",
      "OriginNotFoundError",
    );
  }

  /** Una salida entra como cosa una sola vez (S34). */
  static originAlreadyUsed(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the output already entered an order as a thing",
      "OriginAlreadyUsedError",
    );
  }

  static invalidSecret(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "a secret must be a non-empty string",
      "InvalidSecretError",
    );
  }

  static secretNotFound(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the item has no stored secret", "SecretNotFoundError");
  }

  /** Sin causa ni detalle: podrian traer la clave. */
  static secretCipherFailed(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the secret cipher failed", "SecretCipherError");
  }

  static idTaken(): WorkOrderApplicationError {
    return new WorkOrderApplicationError("the generated id is already used", "IdTakenError");
  }

  static numberImmutable(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the number of an order cannot change",
      "OrderNumberImmutableError",
    );
  }

  /** El numero es unico por empresa (S29). */
  static numberTaken(): WorkOrderApplicationError {
    return new WorkOrderApplicationError(
      "the company already has an order with that number",
      "OrderNumberTakenError",
    );
  }

  static invalidQuery(detail: string): WorkOrderApplicationError {
    return new WorkOrderApplicationError(`invalid query: ${detail}`, "InvalidOrderQueryError");
  }
}
