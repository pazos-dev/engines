import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { SessionId } from "../shared/value-objects/session-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";

export interface SessionProps {
  readonly id: SessionId;
  readonly userId: UserId;
  /**
   * La compania activa de la sesion (S2).
   *
   * La sesion la fija, no el usuario: la misma persona puede estar en dos companias y cada sesion
   * trabaja en una sola. Cambiarla es un caso de uso (T10), no una mutacion de este objeto.
   */
  readonly companyId: CompanyId;
  /**
   * Hash del token opaco de la sesion.
   *
   * El token crudo no entra nunca al dominio (D39): lo genera el llamador con `TokenGenerator` y lo
   * hashea con `PasswordHasher` (T8), y solo el hash se persiste.
   */
  readonly tokenHash: string;
  /** Cuando se emitio la ventana vigente. Rotar la corre hacia adelante. */
  readonly issuedAt: Date;
  /** Fin de la ventana vigente: 12 horas desde `issuedAt`, o el tope absoluto si cae antes. */
  readonly expiresAt: Date;
  /** Tope de la cadena de rotaciones, contado desde su primera emision (S7, D13). */
  readonly absoluteExpiresAt: Date;
  /** Cuando se revoco. Ausente significa viva; presente pero invalido es un error. */
  readonly revokedAt?: Date;
}
