import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion de asignaciones de politicas. */
export class AssignmentApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidCommand(message: string): AssignmentApplicationError {
    return new AssignmentApplicationError(message, "InvalidAssignmentCommandError");
  }

  static assignmentNotFound(assignmentId: string): AssignmentApplicationError {
    return new AssignmentApplicationError(
      `assignment ${assignmentId} was not found`,
      "AssignmentNotFoundError",
    );
  }

  static assignmentAlreadyExists(
    policyId: string,
    sellableId: string,
    counterpartyId?: string,
  ): AssignmentApplicationError {
    const scope = counterpartyId === undefined ? "general" : `counterparty ${counterpartyId}`;
    return new AssignmentApplicationError(
      `policy ${policyId} is already assigned to sellable ${sellableId} for ${scope}`,
      "AssignmentAlreadyExistsError",
    );
  }

  static assignmentIdAlreadyExists(assignmentId: string): AssignmentApplicationError {
    return new AssignmentApplicationError(
      `assignment ${assignmentId} already exists`,
      "AssignmentIdAlreadyExistsError",
    );
  }
}
