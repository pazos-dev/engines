import { TextRules } from "../shared/rules/text.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { Email } from "../shared/value-objects/email.js";
import type { InvitationId } from "../shared/value-objects/invitation-id.js";
import { RoleId } from "../shared/value-objects/role-id.js";
import { UserId } from "../shared/value-objects/user-id.js";
import type { InvitationProps, InvitationStatus, InvitationView } from "./dto.js";
import { InvitationError } from "./errors.js";
import { InvitationRules } from "./rules.js";

/**
 * Invitacion a una compania: la plaza reservada antes de que la persona exista como miembro
 * (S5, S15, D19).
 *
 * Es un agregado propio y no un estado de la membresia: el invitado puede no tener usuario todavia,
 * y la colision de correo (D40) se resuelve recien al aceptar, que es de T12. Es inmutable, y toda
 * operacion que depende del tiempo recibe `now` como argumento porque el dominio no lee el reloj.
 */
export class Invitation {
  readonly id: InvitationId;
  readonly companyId: CompanyId;
  readonly email: Email;
  readonly roleIds: readonly RoleId[];
  readonly status: InvitationStatus;
  readonly tokenHash: string;
  readonly invitedByUserId: UserId | undefined;
  readonly #expiresAt: number;
  readonly #acceptedAt: number | undefined;
  readonly #revokedAt: number | undefined;

  constructor(props: InvitationProps) {
    // Un estado ausente se completa con `pending`. Uno presente pero invalido, `null` incluido, no.
    const status = props.status === undefined ? "pending" : props.status;

    if (!InvitationRules.isStatus(status)) {
      throw InvitationError.unknownStatus(status);
    }

    if (!InvitationRules.isInstant(props.expiresAt)) {
      throw InvitationError.invalidInstant("expiresAt", props.expiresAt);
    }

    if (!InvitationRules.isTokenHash(props.tokenHash)) {
      throw InvitationError.invalidTokenHash();
    }

    if (props.invitedByUserId !== undefined && !(props.invitedByUserId instanceof UserId)) {
      throw InvitationError.invalidInvitedBy(props.invitedByUserId);
    }

    this.#acceptedAt = Invitation.terminalInstant(
      "acceptedAt",
      props.acceptedAt,
      status,
      status === "accepted",
    );
    this.#revokedAt = Invitation.terminalInstant(
      "revokedAt",
      props.revokedAt,
      status,
      status === "revoked",
    );

    this.id = props.id;
    this.companyId = props.companyId;
    this.email = props.email;
    this.status = status;
    this.tokenHash = TextRules.normalizeText(props.tokenHash);
    this.roleIds = Invitation.normalizeRoleIds(props.roleIds);
    this.invitedByUserId = props.invitedByUserId;
    // Se guarda el instante, no el `Date` recibido: un `Date` es mutable y `Object.freeze` no lo
    // congela, asi que quien lo paso no puede mover el vencimiento por detras.
    this.#expiresAt = props.expiresAt.getTime();
    Object.freeze(this);
  }

  /** El instante de vencimiento guardado, como copia. */
  get expiresAt(): Date {
    return new Date(this.#expiresAt);
  }

  get acceptedAt(): Date | undefined {
    return this.#acceptedAt === undefined ? undefined : new Date(this.#acceptedAt);
  }

  get revokedAt(): Date | undefined {
    return this.#revokedAt === undefined ? undefined : new Date(this.#revokedAt);
  }

  /**
   * Si la invitacion reserva un lugar del plan (S15, D19).
   *
   * Solo la pendiente lo ocupa. Aceptar **no** consume una plaza nueva (D25): la reservada se
   * convierte en la membresia activa del que acepta, asi que el total no cambia.
   */
  get occupiesSeat(): boolean {
    return InvitationRules.occupiesSeat(this.status);
  }

  /** El vencimiento incluye el instante exacto: a las `expiresAt` la invitacion ya no sirve. */
  isExpiredAt(now: Date): boolean {
    this.assertInstant("now", now);

    return this.status === "pending" && now.getTime() >= this.#expiresAt;
  }

  /** Aceptar es terminal; el alta de la membresia y el usuario es de T12. */
  accept(now: Date): Invitation {
    this.assertAcceptable(now);

    return this.transitionTo("accepted", { acceptedAt: new Date(now.getTime()) });
  }

  /**
   * Revocar es terminal y libera el lugar. `now` existe porque revocar una invitacion que ya vencio
   * se rechaza: primero vence, y registrarla como revocada seria anotar un hecho que no ocurrio.
   */
  revoke(now: Date): Invitation {
    this.assertInstant("now", now);
    this.assertPending("revoked");

    if (this.isExpiredAt(now)) {
      throw InvitationError.expired(this.expiresAt);
    }

    return this.transitionTo("revoked", { revokedAt: new Date(now.getTime()) });
  }

  /** Vencer es terminal y libera el lugar; solo tiene sentido cuando ya vencio. */
  expire(now: Date): Invitation {
    this.assertInstant("now", now);
    this.assertPending("expired");

    if (!this.isExpiredAt(now)) {
      throw InvitationError.notYetExpired(this.expiresAt);
    }

    return this.transitionTo("expired");
  }

  /** Vista serializable y redactada: nunca expone `tokenHash` (S19/A12). */
  toView(): InvitationView {
    return Object.freeze({
      id: this.id.value,
      companyId: this.companyId.value,
      email: this.email.value,
      roleIds: Object.freeze(this.roleIds.map((roleId) => roleId.value)),
      status: this.status,
      ...(this.invitedByUserId === undefined
        ? {}
        : { invitedByUserId: this.invitedByUserId.value }),
      expiresAt: new Date(this.#expiresAt).toISOString(),
      ...(this.#acceptedAt === undefined
        ? {}
        : { acceptedAt: new Date(this.#acceptedAt).toISOString() }),
      ...(this.#revokedAt === undefined
        ? {}
        : { revokedAt: new Date(this.#revokedAt).toISOString() }),
    });
  }

  private assertAcceptable(now: Date): void {
    this.assertInstant("now", now);
    this.assertPending("accepted");

    if (this.isExpiredAt(now)) {
      throw InvitationError.expired(this.expiresAt);
    }
  }

  private assertInstant(field: string, value: unknown): void {
    if (!InvitationRules.isInstant(value)) {
      throw InvitationError.invalidInstant(field, value);
    }
  }

  private assertPending(target: InvitationStatus): void {
    if (this.status !== "pending") {
      throw InvitationError.cannotTransition(this.status, target);
    }
  }

  private transitionTo(
    status: InvitationStatus,
    terminal: { readonly acceptedAt?: Date; readonly revokedAt?: Date } = {},
  ): Invitation {
    if (!InvitationRules.canTransition(this.status, status)) {
      throw InvitationError.cannotTransition(this.status, status);
    }

    return new Invitation({
      id: this.id,
      companyId: this.companyId,
      email: this.email,
      roleIds: this.roleIds,
      status,
      expiresAt: this.expiresAt,
      tokenHash: this.tokenHash,
      ...(this.invitedByUserId === undefined ? {} : { invitedByUserId: this.invitedByUserId }),
      ...(terminal.acceptedAt === undefined ? {} : { acceptedAt: terminal.acceptedAt }),
      ...(terminal.revokedAt === undefined ? {} : { revokedAt: terminal.revokedAt }),
    });
  }

  /**
   * Una lista ausente es una invitacion sin roles. Una presente pero invalida —`null` incluido— no
   * se convierte en lista vacia: se rechaza, igual que un estado `null`.
   */
  private static normalizeRoleIds(roleIds: unknown): readonly RoleId[] {
    if (roleIds === undefined) {
      return Object.freeze([]);
    }

    if (!Array.isArray(roleIds)) {
      throw InvitationError.invalidRoleIds(roleIds);
    }

    const unique: RoleId[] = [];

    for (const roleId of roleIds) {
      if (!(roleId instanceof RoleId)) {
        throw InvitationError.invalidRoleId(roleId);
      }

      if (!unique.some((known) => known.equals(roleId))) {
        unique.push(roleId);
      }
    }

    return Object.freeze(unique);
  }

  private static terminalInstant(
    field: string,
    value: Date | undefined,
    status: InvitationStatus,
    matchesStatus: boolean,
  ): number | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!InvitationRules.isInstant(value)) {
      throw InvitationError.invalidInstant(field, value);
    }

    if (!matchesStatus) {
      throw InvitationError.timestampMismatch(field, status);
    }

    return value.getTime();
  }
}
