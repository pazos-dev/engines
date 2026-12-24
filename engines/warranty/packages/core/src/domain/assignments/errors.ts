import { DomainError } from "../shared/index.js";

/** Errores de las asignaciones de politicas a sellables y terceros. */
export class AssignmentError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidAssignment(message = "assignment must be valid"): AssignmentError {
    return new AssignmentError(message, "InvalidAssignmentError");
  }

  static invalidActive(message = "assignment active must be a boolean"): AssignmentError {
    return new AssignmentError(message, "InvalidAssignmentActiveError");
  }
}
