import { resolveEffectivePermissions } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, UserId } from "../../domain/shared/index.js";
import type { MembershipRepository } from "../company/index.js";
import { PermissionContext } from "./permission-context.js";
import { PermissionRules } from "./permission-rules.js";
import type { CompanyPermissionRepository, RoleRepository } from "./ports.js";

/** De quien, en que compania. El actor se pasa como argumento y nunca se lee de un token. */
export interface GetEffectivePermissionsInput {
  readonly companyId: string;
  readonly userId: string;
}

/**
 * Lo que resuelve el caso de uso.
 *
 * Es un objeto con nombre propio y no un `Set` suelto: los eventos de T13 y la guarda de D23 entran
 * sin cambiar la firma, y el host no tiene que recordar que la resolucion devuelve claves.
 */
export interface EffectivePermissionsResult {
  readonly permissions: PermissionContext;
}

/**
 * Los permisos efectivos de un usuario en una compania, resueltos **una vez** por request (D27, L11).
 *
 * La regla, en un solo lugar: union de las claves de los roles de la membresia, interseccion con el
 * catalogo que el host registro, menos lo que la compania desactivo. La union la hace el dominio
 * (`resolveEffectivePermissions`); la interseccion y la resta las aplica `PermissionContext` al
 * construirse, asi que el contexto no puede contradecir la regla.
 *
 * Tres desenlaces que **no** llegan a leer nada:
 *
 * - no hay membresia: el usuario no esta en la compania, y no hay roles que buscar;
 * - la membresia no esta activa —suspendida o dada de baja—: un miembro que no esta activo no actua
 *   (L15). Sus permisos no se resuelven, porque no hay nada que autorizar;
 * - la membresia no tiene roles: la union es vacia y no hace falta ni leer roles ni leer que
 *   desactivo la compania.
 *
 * En los tres casos el contexto es valido y no concede nada: negar es el default seguro, y negar es
 * el mismo resultado que se obtendria leyendo todo.
 *
 * Las lecturas que si hace son **dos**: los roles de la membresia, por sus ids y con la compania
 * (D35), y las claves desactivadas. Una query por permiso, o una resolucion por cada `can()`, es lo
 * que D27 y L11 piden no hacer.
 */
export class GetEffectivePermissions {
  private constructor() {}

  static async execute(
    memberships: MembershipRepository,
    roles: RoleRepository,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    input: GetEffectivePermissionsInput,
  ): Promise<EffectivePermissionsResult> {
    // La forma se valida antes de tocar cualquier puerto: un id vacio tiraria el error de su objeto
    // de valor, con nombre, en vez de buscarse a ciegas (L13).
    const companyId = new CompanyId(input.companyId);
    const userId = new UserId(input.userId);
    const membership = await memberships.findByCompanyAndUser(companyId, userId);

    if (membership === null) {
      return {
        permissions: new PermissionContext({ companyId, userId, catalog, membershipActive: false }),
      };
    }

    const member = {
      companyId,
      userId,
      membershipId: membership.id,
      membershipActive: membership.isActive,
      catalog,
    };

    if (PermissionRules.resolvesNoPermissions(membership)) {
      return { permissions: new PermissionContext(member) };
    }

    const assigned = await roles.findByIds(companyId, membership.roleIds);
    const disabledPermissionKeys = await companyPermissions.listDisabled(companyId);

    return {
      permissions: new PermissionContext({
        ...member,
        permissionKeys: [...resolveEffectivePermissions(membership, assigned)],
        disabledPermissionKeys,
      }),
    };
  }
}
