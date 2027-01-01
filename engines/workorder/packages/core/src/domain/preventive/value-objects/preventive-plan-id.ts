import { TextRules } from "../../shared/rules/text.js";
import { PreventivePlanError } from "../errors.js";

export class PreventivePlanId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => PreventivePlanError.invalidId());
    Object.freeze(this);
  }

  equals(other: PreventivePlanId): boolean {
    return other instanceof PreventivePlanId && this.value === other.value;
  }
}
