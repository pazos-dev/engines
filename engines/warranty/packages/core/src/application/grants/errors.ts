import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion de garantias y su evidencia. */
export class GrantApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidCommand(message: string): GrantApplicationError {
    return new GrantApplicationError(message, "InvalidGrantCommandError");
  }

  static invalidQuery(message: string): GrantApplicationError {
    return new GrantApplicationError(message, "InvalidGrantQueryError");
  }

  static grantNotFound(grantId: string): GrantApplicationError {
    return new GrantApplicationError(`grant ${grantId} was not found`, "GrantNotFoundError");
  }

  static grantIdAlreadyExists(grantId: string): GrantApplicationError {
    return new GrantApplicationError(
      `grant ${grantId} already exists`,
      "GrantIdAlreadyExistsError",
    );
  }

  static snapshotNotFound(
    policyId: string,
    policyVersion: number,
    tracking: string,
  ): GrantApplicationError {
    return new GrantApplicationError(
      `policy ${policyId} version ${policyVersion} has no frozen ${tracking} snapshot`,
      "GrantSnapshotNotFoundError",
    );
  }
}
