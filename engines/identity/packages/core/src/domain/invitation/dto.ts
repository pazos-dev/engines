import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { Email } from "../shared/value-objects/email.js";
import type { InvitationId } from "../shared/value-objects/invitation-id.js";
import type { RoleId } from "../shared/value-objects/role-id.js";

/**
 * Estados de la invitacion (D30). `pending` es el unico estado no terminal: la invitacion emitida
 * reserva el lugar (S15, D19) y aceptarla, revocarla o dejarla vencer lo libera.
 */
export type InvitationStatus = "pending" | "accepted" | "revoked" | "expired";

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
}
