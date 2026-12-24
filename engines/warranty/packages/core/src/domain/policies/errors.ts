import { DomainError } from "../shared/index.js";

/** Errores de las politicas de garantia y sus snapshots congelados. */
export class PolicyError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidPolicy(message = "policy must be a valid object"): PolicyError {
    return new PolicyError(message, "InvalidPolicyError");
  }

  static invalidName(message = "policy name must be a non-empty string"): PolicyError {
    return new PolicyError(message, "InvalidPolicyNameError");
  }

  static invalidDescription(
    message = "policy description must be a non-empty string",
  ): PolicyError {
    return new PolicyError(message, "InvalidPolicyDescriptionError");
  }

  static invalidCoverage(message = "policy coverage must be valid"): PolicyError {
    return new PolicyError(message, "InvalidPolicyCoverageError");
  }

  static invalidStartsOn(
    message = "policy startsOn must be invoice, delivery, activation or manual",
  ): PolicyError {
    return new PolicyError(message, "InvalidPolicyStartsOnError");
  }

  static invalidTerm(message = "policy term must be a Term"): PolicyError {
    return new PolicyError(message, "InvalidPolicyTermError");
  }

  static invalidReplacementPolicy(
    message = "policy replacementPolicy must be remaining, restart or manual",
  ): PolicyError {
    return new PolicyError(message, "InvalidPolicyReplacementPolicyError");
  }

  static invalidActive(message = "policy active must be a boolean"): PolicyError {
    return new PolicyError(message, "InvalidPolicyActiveError");
  }

  static invalidVersion(message = "policy version must be a positive integer"): PolicyError {
    return new PolicyError(message, "InvalidPolicyVersionError");
  }

  static invalidTracking(message = "policy tracking must be quantity or unit"): PolicyError {
    return new PolicyError(message, "InvalidPolicyTrackingError");
  }

  static invalidSnapshot(message = "policy snapshot must capture a valid policy"): PolicyError {
    return new PolicyError(message, "InvalidPolicySnapshotError");
  }
}
