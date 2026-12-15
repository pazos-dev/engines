import { RoleIdError } from "../errors/role-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a un rol dentro de una compania.
 *
 * Es opaco y no lleva el nombre del rol: comparar roles por nombre es justo lo que la guarda
 * anti-escalada (D23) prohibe.
 */
export class RoleId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw RoleIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: RoleId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
