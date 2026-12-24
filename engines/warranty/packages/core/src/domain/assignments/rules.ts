import { AssignmentId, CounterpartyId, PolicyId, SellableId } from "../shared/index.js";
import { AssignmentError } from "./errors.js";

/** Reglas de validacion de una asignacion de politica. */
export class AssignmentRules {
  private constructor() {}

  static requireId(value: unknown): AssignmentId {
    if (!(value instanceof AssignmentId)) {
      throw AssignmentError.invalidAssignment("assignment id must be an AssignmentId");
    }
    return value;
  }

  static requirePolicyId(value: unknown): PolicyId {
    if (!(value instanceof PolicyId)) {
      throw AssignmentError.invalidAssignment("assignment policyId must be a PolicyId");
    }
    return value;
  }

  static requireSellableId(value: unknown): SellableId {
    if (!(value instanceof SellableId)) {
      throw AssignmentError.invalidAssignment("assignment sellableId must be a SellableId");
    }
    return value;
  }

  static optionalCounterpartyId(value: unknown): CounterpartyId | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!(value instanceof CounterpartyId)) {
      throw AssignmentError.invalidAssignment(
        "assignment counterpartyId must be a CounterpartyId when present",
      );
    }
    return value;
  }

  static requireActive(value: unknown): boolean {
    if (typeof value !== "boolean") {
      throw AssignmentError.invalidActive();
    }
    return value;
  }
}
