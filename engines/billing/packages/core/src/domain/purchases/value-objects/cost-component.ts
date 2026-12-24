import { Money } from "@pazos-dev/money";

import { PurchaseError } from "../errors.js";

export type PurchaseCostComponentKind = "freight" | "insurance" | "perception" | "other";

export interface PurchaseCostComponentInput {
  readonly kind: PurchaseCostComponentKind;
  readonly description?: string | null | undefined;
  readonly amount: Money;
  readonly lineId?: string | null | undefined;
}

const KINDS: readonly PurchaseCostComponentKind[] = ["freight", "insurance", "perception", "other"];

/** Componente de costo de una compra (flete, seguro, percepcion u otro) trazable a opcional linea. */
export class PurchaseCostComponent {
  readonly kind: PurchaseCostComponentKind;
  readonly description: string | null;
  readonly amount: Money;
  readonly lineId: string | null;

  constructor(input: PurchaseCostComponentInput) {
    if (typeof input !== "object" || input === null) {
      throw PurchaseError.invalidCostComponent("component must be an object");
    }
    if (
      typeof input.kind !== "string" ||
      !KINDS.includes(input.kind as PurchaseCostComponentKind)
    ) {
      throw PurchaseError.invalidCostComponent(`unsupported kind ${String(input.kind)}`);
    }
    if (!(input.amount instanceof Money)) {
      throw PurchaseError.invalidCostComponent("amount must be a Money");
    }
    if (input.amount.minorUnits < 0n) {
      throw PurchaseError.invalidCostComponent("amount must not be negative");
    }
    const description = optionalText(input.description, "description");
    if (input.kind === "other" && description === null) {
      throw PurchaseError.invalidCostComponent("other cost component requires a description");
    }
    this.kind = input.kind;
    this.description = description;
    this.amount = input.amount;
    this.lineId = optionalText(input.lineId, "lineId");
    Object.freeze(this);
  }
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidCostComponent(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}
