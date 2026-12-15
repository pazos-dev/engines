import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, MembershipId, RoleId } from "../../domain/shared/index.js";
import type { CompanyUnitOfWork, MembershipRepository } from "../company/index.js";
import { RoleManagementError } from "./errors.js";
import { GetEffectivePermissions } from "./get-effective-permissions.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La revocacion: a que membresia, que rol, y quien la pide (D22, D23). */
export interface RevokeRoleInput {
  readonly companyId: string;
  readonly membershipId: string;
  readonly roleId: string;
  /**
   * El rol `owner` de la compania, por id y nunca por nombre (D23, D22).
   *
   * Entra porque sacarlo no es una revocacion de rol: es un cambio de ownership, y este caso de uso lo
   * rechaza para que la operacion que si sabe contar owners activos sea la unica que lo haga.
   */
  readonly ownerRoleId: string;
  /** Quien revoca: sus permisos efectivos deciden si el rol excede los propios (D23). */
  readonly actorUserId: string;
}

/** La membresia como quedo guardada, sin el rol. */
export interface RevokeRoleResult {
  readonly membership: Membership;
}

/**
 * Quitar un rol de una membresia (S19, D22, D23).
 *
 * Dos negativas antes de escribir, y despues la escritura:
 *
 * 1. **D23**: el rol tiene que estar entero dentro del conjunto efectivo del actor. Vale igual que al
 *    asignar porque quitar un rol tambien es administrar privilegios: un admin que no alcanza al rol
 *    `owner` no lo quita de la membresia de otro.
 * 2. **D22**: el rol `owner` no se revoca por aca. `isOwnershipRole` lo reconoce **por id** y el caso
 *    de uso se niega con `OwnershipRoleNotRevocableError`: sacarlo exige `TransferOwnership` —que deja
 *    un owner activo— o la degradacion del agregado, que es la que sabe si queda algun owner. Un
 *    `revokeRole` generico dejaria la compania sin gobierno y sin que ninguna regla de ownership se
 *    haya consultado.
 *
 * Quitar un rol que la membresia no tiene no es un error: la membresia normaliza sus ids y la fila no
 * cambia. Es la misma operacion pedida dos veces, y negarla obligaria al host a leer primero para
 * saber si puede pedirla.
 *
 * Comparte `runLocked(companyId)` con `AssignRole` (S6): las dos leen y reescriben los roles de la
 * membresia, y sin el mismo bloqueo una asignacion concurrente perderia el cambio de la otra.
 */
export class RevokeRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    unitOfWork: CompanyUnitOfWork,
    input: RevokeRoleInput,
  ): Promise<RevokeRoleResult> {
    const companyId = new CompanyId(input.companyId);
    const membershipId = new MembershipId(input.membershipId);
    const roleId = new RoleId(input.roleId);
    const ownerRoleId = new RoleId(input.ownerRoleId);

    return unitOfWork.runLocked(companyId, async () => {
      const { permissions } = await GetEffectivePermissions.execute(
        memberships,
        roles,
        companyPermissions,
        catalog,
        { companyId: input.companyId, userId: input.actorUserId },
      );

      const role = await requireCompanyRole(roles, companyId, roleId);

      if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, permissions)) {
        throw RoleManagementError.escalationDenied(role.name);
      }

      if (RoleGrantRules.isOwnershipRole(roleId, ownerRoleId)) {
        throw RoleManagementError.ownershipRoleNotRevocable(role.name);
      }

      const membership = await memberships.findById(companyId, membershipId);

      if (membership === null) {
        throw RoleManagementError.unknownMembership(companyId, membershipId);
      }

      const next = membership.revokeRole(roleId);

      await memberships.update(next);

      return { membership: next };
    });
  }
}
