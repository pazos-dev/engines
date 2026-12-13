import { SessionIdError } from "../errors/session-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a una sesion abierta (S1, D39).
 *
 * Es opaco a proposito y se recorta por la misma razon que `InvitationId`: dos cargas del mismo
 * identificador tienen que apuntar a la misma sesion. El id no cambia al rotar el token: lo que se
 * reemplaza es el secreto, no la sesion.
 */
export class SessionId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw SessionIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: SessionId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
