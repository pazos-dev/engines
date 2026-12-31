import { TextRules } from "../../shared/rules/text.js";
import { AuthorizationError } from "../errors.js";

export class AuthorizationId {
  readonly value: string;

  constructor(value: string) {
    this.value = TextRules.requireText(value, () => AuthorizationError.invalidId());
    Object.freeze(this);
  }

  equals(other: AuthorizationId): boolean {
    return other instanceof AuthorizationId && other.value === this.value;
  }
}
