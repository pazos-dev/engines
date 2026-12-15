import { UserIdError } from "../errors/user-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a un usuario del motor.
 *
 * Es opaco a proposito: el host lo genera y el motor no lo interpreta. Se recorta para que dos
 * cargas del mismo identificador apunten al mismo usuario.
 */
export class UserId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw UserIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: UserId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
