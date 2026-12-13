import type { InvitationStatus } from "./dto.js";

/**
 * Transiciones legales de la invitacion (D30).
 *
 * `accepted`, `revoked` y `expired` son terminales: una invitacion no vuelve a pendiente ni cambia
 * de final. Una transicion que no figura aca es un error de dominio con nombre, no un `if` suelto.
 */
const TRANSITIONS: Readonly<Record<InvitationStatus, readonly InvitationStatus[]>> = {
  pending: ["accepted", "revoked", "expired"],
  accepted: [],
  revoked: [],
  expired: [],
};

const STATUSES: readonly InvitationStatus[] = ["pending", "accepted", "revoked", "expired"];

/**
 * Un hash mas corto que esto no es un hash, es una credencial adivinable guardada por error. El
 * algoritmo y su costo son de T8; aca solo se rechaza lo que no puede ser el resultado de uno.
 */
export const MIN_TOKEN_HASH_LENGTH = 32;

/** Holgura suficiente para hex o base64 de un digest de 256 bits, sin permitir un texto libre. */
export const MAX_TOKEN_HASH_LENGTH = 512;

const WHITESPACE = /\s/;

export class InvitationRules {
  private constructor() {}

  static isStatus(value: unknown): value is InvitationStatus {
    return STATUSES.includes(value as InvitationStatus);
  }

  static canTransition(from: InvitationStatus, to: InvitationStatus): boolean {
    return TRANSITIONS[from].includes(to);
  }

  /**
   * Cupo reservado (S15, D19): solo la invitacion pendiente ocupa un lugar del plan. Revocar o
   * vencer lo libera, y aceptar lo convierte en membresia activa sin sumar otro (D25).
   */
  static occupiesSeat(status: InvitationStatus): boolean {
    return status === "pending";
  }

  /** Un instante es un `Date` con un tiempo real: `new Date(NaN)` no es una fecha. */
  static isInstant(value: unknown): value is Date {
    return value instanceof Date && !Number.isNaN(value.getTime());
  }

  /**
   * Forma del hash guardado: texto, entre el minimo y el maximo, sin espacios adentro. Se valida
   * sobre el valor recortado, que es el que se persiste.
   */
  static isTokenHash(value: unknown): value is string {
    if (typeof value !== "string") {
      return false;
    }

    const hash = value.trim();

    return (
      hash.length >= MIN_TOKEN_HASH_LENGTH &&
      hash.length <= MAX_TOKEN_HASH_LENGTH &&
      !WHITESPACE.test(hash)
    );
  }
}
