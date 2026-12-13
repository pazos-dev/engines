import { InvitationIdError } from "../errors/invitation-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a una invitacion a una compania (D19).
 *
 * Es opaco a proposito y se recorta por la misma razon que `UserId`: dos cargas del mismo
 * identificador tienen que apuntar a la misma invitacion.
 */
export class InvitationId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw InvitationIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: InvitationId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
