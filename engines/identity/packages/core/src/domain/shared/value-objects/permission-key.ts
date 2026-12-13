import { PermissionKeyError } from "../errors/permission-key-errors.js";
import { TextRules } from "../rules/text.js";

/** Largo que entra comodo en la columna de `role_permission` y en una fila de auditoria. */
const MAX_PERMISSION_KEY_LENGTH = 100;

/**
 * Al menos dos segmentos separados por punto, cada uno en minusculas, digitos o guion.
 *
 * Se exige el punto porque una clave sin espacio de nombres (`read`) no dice de que modulo habla y
 * termina chocando con la de otro motor. No se recorta ni se pasa a minusculas: la clave es un
 * identificador persistido (D35) y normalizarla en silencio la convertiria en otra clave distinta de
 * la que el host registro.
 */
const KEY_SHAPE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/**
 * Clave de permiso, opaca para el motor (D28).
 *
 * El catalogo lo registra el host al construir el motor: el core no conoce `inventory.*` ni ninguna
 * otra clave de negocio, solo la forma que una clave tiene que cumplir.
 */
export class PermissionKey {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw PermissionKeyError.invalid();
    }

    if (!TextRules.isWithinLength(value, MAX_PERMISSION_KEY_LENGTH)) {
      throw PermissionKeyError.tooLong(MAX_PERMISSION_KEY_LENGTH);
    }

    if (!KEY_SHAPE.test(value)) {
      throw PermissionKeyError.invalid();
    }

    this.value = value;
    Object.freeze(this);
  }

  equals(other: PermissionKey): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
