import { MembershipIdError } from "../errors/membership-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a una membresia: el vinculo entre un usuario y una compania (D3).
 *
 * Es opaco a proposito y se recorta por la misma razon que `UserId`: dos cargas del mismo
 * identificador tienen que apuntar a la misma membresia.
 */
export class MembershipId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw MembershipIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: MembershipId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
