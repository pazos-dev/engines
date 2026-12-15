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
   * El token crudo no entra nunca al dominio (D39): lo genera el llamador con `TokenGenerator`, lo
   * hashea con un digest rapido de una sola via —sha-256 alcanza, porque el token ya es aleatorio de
   * 256 bits— y solo el hash se persiste (S15).
   *
   * **No** se hashea con `PasswordHasher`. Ese KDF existe para la contrasena (`Credential`), donde
   * el secreto es adivinable y hay que pagar 232 ms por hash; pagarlos en cada request de una sesion
   * no compra seguridad y cuesta latencia.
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

/**
 * Los datos de un login que abre una cadena nueva (S16).
 *
 * No lleva instantes: los deriva `Session.open` de las constantes de D13, que es justo lo que la
 * factory cierra. El `id` si viene del llamador, porque generarlo es del puerto `IdGenerator` (T8).
 */
export interface SessionOpenProps {
  readonly id: SessionId;
  readonly userId: UserId;
  readonly companyId: CompanyId;
  readonly tokenHash: string;
  /** El instante del login: `issuedAt` de la ventana nueva. */
  readonly now: Date;
}
