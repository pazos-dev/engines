import { TextRules } from "../../shared/rules/text.js";
import { OrderError } from "../errors.js";

/** Identificador opaco y estable: nunca se normaliza ni se supone un formato. */
export class OrderId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => OrderError.invalidId());
    Object.freeze(this);
  }

  equals(other: OrderId): boolean {
    return other instanceof OrderId && other.value === this.value;
  }
}
