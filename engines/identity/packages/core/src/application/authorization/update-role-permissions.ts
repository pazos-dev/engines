import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { Role } from "../../domain/role/index.js";
import { CompanyId, RoleId } from "../../domain/shared/index.js";
import type { MembershipRepository } from "../company/index.js";
import { IdentityEvents } from "../shared/index.js";
import type { Clock, IdentityEvent } from "../shared/index.js";
import { RoleManagementError } from "./errors.js";
import { GetEffectivePermissions } from "./get-effective-permissions.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";
import { RoleAuthoringRules } from "./role-authoring-rules.js";
import { RoleGrantRules } from "./role-grant-rules.js";
import { requireCompanyRole } from "./role-reads.js";

/** La edicion de un rol: el rol, el actor que la pide y el estado al que queda (S13, D17, D23). */
export interface UpdateRolePermissionsInput {
  readonly companyId: string;
  readonly roleId: string;
  /** Quien edita: sus permisos efectivos deciden si el rol excede los propios (D23). */
  readonly actorUserId: string;
  /**
   * El nombre nuevo. Ausente conserva el que el rol tiene; presente pero invalido (`null` incluido) lo
   * rechaza el agregado (L13). El unico por compania de D35 y el adaptador son los que deciden si el
   * nombre nuevo se repite (T14).
   */
  readonly name?: string;
  /** Las claves nuevas del rol, completas. Ausente conserva las actuales (S18); `[]` explicito limpia. */
  readonly permissionKeys?: readonly string[];
}

/** El rol como quedo guardado. */
export interface UpdateRolePermissionsResult {
  readonly role: Role;
  /** `RolePermissionsChanged` con las claves **nuevas**, que son el cambio (D36). */
  readonly events: readonly IdentityEvent[];
}

/**
 * Reescribir el nombre y las claves de un rol propio (S13, D17, D23).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
 *
 * Tres negativas, en este orden, y cada una con su nombre:
 *
 * 1. **D17**: un rol de sistema no se edita. Ni el nombre ni las claves. Es la mitad que evita que un
 *    admin reescriba el rol `owner` y se conceda lo que la guarda anti-escalada le niega.
 * 2. **D17**: cada clave nueva tiene que estar en el catalogo. El error es el del catalogo y nombra la
 *    clave; nada se escribe a medias.
 * 3. **D23**: el conjunto de claves del rol de hoy **y** el de despues tienen que estar dentro del
 *    conjunto efectivo del actor. Sin esto, un admin se auto-promueve escribiendo las claves en su
 *    propio rol, sin asignar nada y sin pasar por ningun otro control.
 *
 * El actor resuelve sus permisos **una vez** por request (D27, L11): `GetEffectivePermissions` lee la
 * membresia, sus roles y lo que la compania desactivo, y la guarda compara contra ese conjunto ya
 * armado. Nunca una query por clave.
 */
export class UpdateRolePermissions {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    memberships: MembershipRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    clock: Clock,
    input: UpdateRolePermissionsInput,
  ): Promise<UpdateRolePermissionsResult> {
    const companyId = new CompanyId(input.companyId);
    const roleId = new RoleId(input.roleId);

    const role = await requireCompanyRole(roles, companyId, roleId);

    if (!RoleAuthoringRules.isTenantEditable(role)) {
      throw RoleManagementError.systemRoleNotEditable(role.name);
    }

    // La forma primero (L13): el agregado valida la lista y el nombre nuevo, y normaliza las claves.
    const retitled =
      input.name === undefined
        ? role
        : new Role({
            id: role.id,
            companyId: role.companyId,
            name: input.name,
            isSystem: role.isSystem,
            permissionKeys: role.permissionKeys,
          });
    const permissionKeys =
      input.permissionKeys === undefined ? role.permissionKeys : input.permissionKeys;
    const next = retitled.withPermissions(permissionKeys);

    const unregistered = RoleAuthoringRules.firstUnregisteredKey(catalog, next.permissionKeys);

    if (unregistered !== undefined) {
      throw PermissionCatalogError.unknownKey(unregistered);
    }

    const { permissions } = await GetEffectivePermissions.execute(
      memberships,
      roles,
      companyPermissions,
      catalog,
      { companyId: input.companyId, userId: input.actorUserId },
    );

    if (!RoleGrantRules.canRewriteRole(role.permissionKeys, next.permissionKeys, permissions)) {
      throw RoleManagementError.escalationDenied(role.name);
    }

    await roles.update(next);

    return {
      role: next,
      events: IdentityEvents.of(
        IdentityEvents.rolePermissionsChanged({
          companyId: next.companyId.value,
          roleId: next.id.value,
          permissionKeys: next.permissionKeys,
          occurredAt: clock.now().getTime(),
        }),
      ),
    };
  }
}
