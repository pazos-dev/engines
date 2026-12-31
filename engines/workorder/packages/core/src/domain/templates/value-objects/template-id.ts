import { TextRules } from "../../shared/rules/text.js";
import { TemplateError } from "../errors.js";

export class TemplateId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => TemplateError.invalidId());
    Object.freeze(this);
  }

  equals(other: TemplateId): boolean {
    return other.value === this.value;
  }
}
