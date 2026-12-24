import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion de politicas y sus snapshots. */
export class PolicyApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidCommand(message: string): PolicyApplicationError {
    return new PolicyApplicationError(message, "InvalidPolicyCommandError");
  }

  static invalidQuery(message: string): PolicyApplicationError {
    return new PolicyApplicationError(message, "InvalidPolicyQueryError");
  }

  static policyNotFound(policyId: string): PolicyApplicationError {
    return new PolicyApplicationError(`policy ${policyId} was not found`, "PolicyNotFoundError");
  }

  static policyAlreadyExists(policyId: string): PolicyApplicationError {
    return new PolicyApplicationError(
      `policy ${policyId} already exists`,
      "PolicyAlreadyExistsError",
    );
  }

  static policyVersionConflict(
    policyId: string,
    expectedVersion: number,
    actualVersion?: number,
  ): PolicyApplicationError {
    const detail = actualVersion === undefined ? "" : ` (current version ${actualVersion})`;
    return new PolicyApplicationError(
      `policy ${policyId} version ${expectedVersion} is stale${detail}`,
      "PolicyVersionConflictError",
    );
  }

  static policyInactive(policyId: string): PolicyApplicationError {
    return new PolicyApplicationError(`policy ${policyId} is inactive`, "PolicyInactiveError");
  }

  static policySnapshotConflict(
    policyId: string,
    policyVersion: number,
    tracking?: "quantity" | "unit",
  ): PolicyApplicationError {
    const detail = tracking === undefined ? "" : ` and tracking ${tracking}`;
    return new PolicyApplicationError(
      `policy ${policyId} version ${policyVersion}${detail} already has a different snapshot`,
      "PolicySnapshotConflictError",
    );
  }

  static scopeMismatch(
    message = "company scope does not match the store scope",
  ): PolicyApplicationError {
    return new PolicyApplicationError(message, "WarrantyCompanyScopeMismatchError");
  }
}
