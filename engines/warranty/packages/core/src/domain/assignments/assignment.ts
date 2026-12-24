import type { AssignmentId, CounterpartyId, PolicyId, SellableId } from "../shared/index.js";
import { AssignmentError } from "./errors.js";
import { AssignmentRules } from "./rules.js";

export interface WarrantyPolicyAssignmentProps {
  readonly id?: unknown;
  readonly policyId?: unknown;
  readonly sellableId?: unknown;
  readonly counterpartyId?: unknown;
  readonly active?: unknown;
}

/**
 * Asignacion independiente de una politica a un sellable, general o para un tercero.
 * La direccion y compatibilidad salen de la politica referenciada, nunca de otra importacion.
 */
export class WarrantyPolicyAssignment {
  readonly id: AssignmentId;
  readonly policyId: PolicyId;
  readonly sellableId: SellableId;
  readonly counterpartyId?: CounterpartyId;
  readonly active: boolean;

  private constructor(
    id: AssignmentId,
    policyId: PolicyId,
    sellableId: SellableId,
    counterpartyId: CounterpartyId | undefined,
    active: boolean,
  ) {
    this.id = id;
    this.policyId = policyId;
    this.sellableId = sellableId;
    if (counterpartyId !== undefined) {
      this.counterpartyId = counterpartyId;
    }
    this.active = active;
    Object.freeze(this);
  }

  static create(props: WarrantyPolicyAssignmentProps): WarrantyPolicyAssignment {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw AssignmentError.invalidAssignment("assignment props must be an object");
    }
    const active = props.active === undefined ? true : AssignmentRules.requireActive(props.active);

    return new WarrantyPolicyAssignment(
      AssignmentRules.requireId(props.id),
      AssignmentRules.requirePolicyId(props.policyId),
      AssignmentRules.requireSellableId(props.sellableId),
      AssignmentRules.optionalCounterpartyId(props.counterpartyId),
      active,
    );
  }

  withActive(active: boolean): WarrantyPolicyAssignment {
    return new WarrantyPolicyAssignment(
      this.id,
      this.policyId,
      this.sellableId,
      this.counterpartyId,
      AssignmentRules.requireActive(active),
    );
  }

  activate(): WarrantyPolicyAssignment {
    return this.withActive(true);
  }

  deactivate(): WarrantyPolicyAssignment {
    return this.withActive(false);
  }

  hasLogicalKey(
    policyId: PolicyId,
    sellableId: SellableId,
    counterpartyId: CounterpartyId | undefined,
  ): boolean {
    return (
      this.policyId.equals(policyId) &&
      this.sellableId.equals(sellableId) &&
      sameOptionalId(this.counterpartyId, counterpartyId)
    );
  }
}

function sameOptionalId(
  left: CounterpartyId | undefined,
  right: CounterpartyId | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.equals(right);
}
