import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { MembershipRepository } from "../company/index.js";
import { RoleManagementError } from "./errors.js";
import { GetEffectivePermissions } from "./get-effective-permissions.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La asignacion: a que membresia, que rol y quien la pide (D23, D27). */
export interface AssignRoleInput {
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
  /** Quien asigna: sus permisos efectivos deciden si el rol excede los propios (D23). */
  readonly actorUserId: string;
}

/** La membresia como quedo guardada, con el rol nuevo. */
export interface AssignRoleResult {
  readonly membership: Membership;
}

/**
 * Asignar un rol a una membresia (S19, D23, D27).
 *
 * La guarda anti-escalada es la razon de existir de este caso de uso: sin ella un admin se asigna el
 * rol `owner` y la compania cambia de dueno en un paso. D23 la fija sobre **conjuntos de claves de
 * permiso** —nunca el nombre ni el id del rol— y `RoleGrantRules.isWithinActorPermissions` es esa
 * decision: el rol tiene que estar entero dentro del conjunto efectivo del actor.
 *
 * Los permisos del actor se resuelven **una vez** por request (D27, L11) y con eso alcanza para todas
 * las claves del rol que se quiere asignar. La negativa (`RoleEscalationDeniedError`) nombra el rol y
 * no enumera el conjunto del actor: un mensaje que repita lo que el actor si puede hacer es un mapa de
 * privilegios en un log (D37).
 *
 * No toma el bloqueo de compania de D16/D24: asignar un rol no cambia el cupo ni quita un owner, y los
 * invariantes del ownership no dependen de este camino —el rol `owner` se suma, no se resta, y restarlo
 * esta vedado aca a proposito (`RevokeRole`)—.
 */
export class AssignRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    input: AssignRoleInput,
  ): Promise<AssignRoleResult> {
    const companyId = new CompanyId(input.companyId);
    const membershipId = new MembershipId(input.membershipId);
    const roleId = new RoleId(input.roleId);

    const { permissions } = await GetEffectivePermissions.execute(
      memberships,
      roles,
      companyPermissions,
      catalog,
      { companyId: input.companyId, userId: input.actorUserId },
    );

    const role = await requireCompanyRole(roles, companyId, roleId);

    if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, permissions.keys())) {
      throw RoleManagementError.escalationDenied(role.name);
    }

    const membership = await memberships.findById(companyId, membershipId);

    if (membership === null) {
      throw RoleManagementError.unknownMembership(companyId, membershipId);
    }

    // `assignRole` no duplica: la membresia normaliza sus ids al construirse (S19).
    const next = membership.assignRole(roleId);

    await memberships.update(next);

    return { membership: next };
  }
}
