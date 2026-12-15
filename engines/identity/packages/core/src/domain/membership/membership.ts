import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { MembershipId } from "../shared/value-objects/membership-id.js";
import { RoleId } from "../shared/value-objects/role-id.js";
import type { UserId } from "../shared/value-objects/user-id.js";
import type { MembershipProps, MembershipStatus } from "./dto.js";
import { MembershipError } from "./errors.js";
import { MembershipRules } from "./rules.js";

/**
 * Membresia: la pertenencia de un usuario a una compania (D3, S2).
 *
 * El vinculo N:M vive aca y no en `User`: un usuario puede estar en varias companias y cada
 * membresia tiene sus propios roles (S19, D27). Es inmutable, asi que cada transicion y cada
 * cambio de roles devuelve una membresia nueva.
 */
export class Membership {
  readonly id: MembershipId;
  readonly companyId: CompanyId;
  readonly userId: UserId;
  readonly status: MembershipStatus;
  readonly roleIds: readonly RoleId[];

  constructor(props: MembershipProps) {
    // Un estado ausente se completa con `active`. Uno presente pero invalido, `null` incluido, no.
    const status = props.status === undefined ? "active" : props.status;

    if (!MembershipRules.isStatus(status)) {
      throw MembershipError.unknownStatus(status);
    }

    this.id = props.id;
    this.companyId = props.companyId;
    this.userId = props.userId;
    this.status = status;
    this.roleIds = Membership.normalizeRoleIds(props.roleIds);
    Object.freeze(this);
  }

  get isActive(): boolean {
    return this.status === "active";
  }

  get isSuspended(): boolean {
    return this.status === "suspended";
  }

  get isRemoved(): boolean {
    return this.status === "removed";
  }

  /** Si la membresia ocupa cupo del plan (S20, D26). */
  get occupiesSeat(): boolean {
    return MembershipRules.occupiesSeat(this.status);
  }

  hasRole(roleId: RoleId): boolean {
    return this.roleIds.some((known) => known.equals(roleId));
  }

  suspend(): Membership {
    return this.transitionTo("suspended");
  }

  reactivate(): Membership {
    return this.transitionTo("active");
  }

  /** Baja definitiva: es el unico camino que libera cupo. */
  remove(): Membership {
    return this.transitionTo("removed");
  }

  assignRole(roleId: RoleId): Membership {
    if (!(roleId instanceof RoleId)) {
      throw MembershipError.invalidRoleId(roleId);
    }

    return this.withRoleIds([...this.roleIds, roleId]);
  }

  revokeRole(roleId: RoleId): Membership {
    if (!(roleId instanceof RoleId)) {
      throw MembershipError.invalidRoleId(roleId);
    }

    return this.withRoleIds(this.roleIds.filter((known) => !known.equals(roleId)));
  }

  private transitionTo(status: MembershipStatus): Membership {
    if (!MembershipRules.canTransition(this.status, status)) {
      throw MembershipError.cannotTransition(this.status, status);
    }

    return new Membership({
      id: this.id,
      companyId: this.companyId,
      userId: this.userId,
      status,
      roleIds: this.roleIds,
    });
  }

  private withRoleIds(roleIds: readonly RoleId[]): Membership {
    return new Membership({
      id: this.id,
      companyId: this.companyId,
      userId: this.userId,
      status: this.status,
      roleIds,
    });
  }

  /**
   * Una lista ausente es una membresia sin roles. Una lista presente pero invalida —`null`
   * incluido— no se convierte en lista vacia: se rechaza (misma leccion que un estado `null`).
   */
  private static normalizeRoleIds(roleIds: unknown): readonly RoleId[] {
    if (roleIds === undefined) {
      return Object.freeze([]);
    }

    if (!Array.isArray(roleIds)) {
      throw MembershipError.invalidRoleIds(roleIds);
    }

    const unique: RoleId[] = [];

    for (const roleId of roleIds) {
      if (!(roleId instanceof RoleId)) {
        throw MembershipError.invalidRoleId(roleId);
      }

      if (!unique.some((known) => known.equals(roleId))) {
        unique.push(roleId);
      }
    }

    return Object.freeze(unique);
  }
}
