import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { Email } from "../shared/value-objects/email.js";
import type { InvitationId } from "../shared/value-objects/invitation-id.js";
import type { RoleId } from "../shared/value-objects/role-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";

/**
 * Estados de la invitacion (D30). `pending` es el unico estado no terminal: la invitacion emitida
 * reserva el lugar (S15, D19) y aceptarla, revocarla o dejarla vencer lo libera.
 */
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

/**
 * Vista segura de una invitacion para resultados publicos (S19/A12).
 *
 * No lleva `tokenHash` ni metodos del agregado: solo ids, correo, roles, estado e instantes ISO.
 */
export interface InvitationView {
  readonly id: string;
  readonly companyId: string;
  readonly email: string;
  readonly roleIds: readonly string[];
  readonly status: InvitationStatus;
  readonly invitedByUserId?: string;
  readonly expiresAt: string;
  readonly acceptedAt?: string;
  readonly revokedAt?: string;
}

export interface InvitationProps {
  readonly id: InvitationId;
  readonly companyId: CompanyId;
  /** El correo invitado. Se reusa `Email` para que compare igual que el del usuario (D35). */
  readonly email: Email;
  /** Roles que recibe la membrecia al aceptar (S19, D27). */
  readonly roleIds?: readonly RoleId[];
  readonly status?: InvitationStatus;
  /** Instante de vencimiento que fija el llamador: el dominio nunca lee el reloj del sistema. */
  readonly expiresAt: Date;
  /**
   * Hash del token opaco de la invitacion.
   *
   * El token crudo no entra nunca al dominio: lo genera el llamador con `TokenGenerator`, lo hashea
   * con un digest rapido de una sola via —sha-256 alcanza, porque el token ya es aleatorio de 256
   * bits— y solo el hash se persiste (D19, S15).
   *
   * **No** se hashea con `PasswordHasher`: ese KDF es el de la contrasena (`Credential`), no el de un
   * secreto bearer que se manda una vez y se guarda como hash.
   */
  readonly tokenHash: string;
  /** Quien emitio la invitacion, cuando el caso de uso lo conoce (S9, T11). */
  readonly invitedByUserId?: UserId;
  /** Cuando se acepto. Ausente mientras no sea aceptada; presente pero invalido es un error. */
  readonly acceptedAt?: Date;
  /** Cuando se revoco. Ausente mientras no sea revocada; presente pero invalido es un error. */
  readonly revokedAt?: Date;
}
