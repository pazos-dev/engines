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
   * hashea con `TokenGenerator.hash` (T8), y solo el hash se persiste. **No** se hashea con
   * `PasswordHasher`: scrypt por request convertiria cada validacion de sesion en un costo de 232 ms y
   * 32 MB, que es un DoS de regalo. El token ya es opaco y de alta entropia; el hash caro se reserva a
   * la contrasena, que la elige una persona.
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
  /** Etiqueta opaca del cliente o dispositivo, sin vinculo a hardware (S22, A16). */
  readonly deviceLabel?: string;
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
  /** Etiqueta opaca del cliente o dispositivo, sin vinculo a hardware (S22, A16). */
  readonly deviceLabel?: string;
}

/** Estado expuesto de una sesion en su vista segura (S19/A12). */
export type SessionViewStatus = "active" | "revoked";

/**
 * Vista segura de una sesion para resultados publicos (S19/A12).
 *
 * No lleva `tokenHash` ni metodos del agregado: solo ids, instantes ISO, estado y la etiqueta
 * opaca del dispositivo. Es lo que el host puede serializar sin filtrar el hash persisted.
 */
export interface SessionView {
  readonly id: string;
  readonly userId: string;
  readonly companyId: string;
  readonly status: SessionViewStatus;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt?: string;
  readonly deviceLabel?: string;
}

/** Que hace el login cuando un usuario ya tiene el maximo de sesiones vivas (S22, A16). */
export type SessionOnLimit = "revoke-oldest" | "reject";

/** La politica de sesiones vivas concurrentes por usuario que configura el host (S22, A16). */
export interface SessionPolicy {
  /** Tope de sesiones vivas simultaneas por usuario. Entero mayor o igual que uno. */
  readonly maxActiveSessionsPerUser: number;
  /** Si al llegar al tope se revoca la mas antigua o se rechaza el login. */
  readonly onLimit: SessionOnLimit;
}
