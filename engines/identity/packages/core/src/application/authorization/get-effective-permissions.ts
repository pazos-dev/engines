import { resolveEffectivePermissions } from "../../domain/membership/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, UserId } from "../../domain/shared/index.js";
import type { MembershipRepository } from "../company/index.js";
import { PermissionContext } from "./permission-context.js";
import { PermissionRules } from "./permission-rules.js";
import type {
  CompanyPermissionRepository,
  EffectivePermissionReader,
  RolePermissionReader,
} from "./ports.js";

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
  /**
   * La membresia que se leyo, o `null` cuando el usuario no esta en la compania.
   *
   * Viaja porque quien resuelve los permisos de un **actor** (A2) necesita ademas sus roles asignados
   * para las protecciones que no se contestan con claves, y volver a leer la misma fila para eso seria
   * una segunda lectura del mismo hecho (L11).
   */
  readonly membership: Membership | null;
  /**
   * La union de las claves de los roles de la membresia, **cruda**: sin interseccion con el catalogo y
   * sin restar lo que la compania desactivo.
   *
   * No es lo que concede —eso es `permissions`—, y por eso viaja aparte: es lo que los roles de la
   * membresia definen, y es la unica comparacion posible para devolver una clave desactivada, porque
   * una clave desactivada no la tiene nadie (A2, D21).
   */
  readonly rolePermissionKeys: ReadonlySet<string>;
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
 *
 * `executeWithReader` es el camino agregado (S12, T15): una sola lectura devuelve la membresia, la
 * union cruda y las claves efectivas ya sin retiradas ni desactivadas. `execute` conserva los tres
 * puertos para los llamadores que ya los tienen cableados.
 */
export class GetEffectivePermissions {
  private constructor() {}

  /** Resuelve los permisos efectivos con la proyeccion agregada de un solo viaje al almacen. */
  static async executeWithReader(
    reader: EffectivePermissionReader,
    catalog: PermissionCatalog,
    input: GetEffectivePermissionsInput,
  ): Promise<EffectivePermissionsResult> {
    const companyId = new CompanyId(input.companyId);
    const userId = new UserId(input.userId);
    const projection = await reader.findByCompanyAndUser(companyId, userId);

    if (projection === null) {
      return {
        permissions: new PermissionContext({ companyId, userId, catalog, membershipActive: false }),
        membership: null,
        rolePermissionKeys: NO_KEYS,
      };
    }

    const { membership } = projection;

    if (PermissionRules.resolvesNoPermissions(membership)) {
      return {
        permissions: new PermissionContext({
          companyId,
          userId,
          membershipId: membership.id,
          membershipActive: membership.isActive,
          catalog,
        }),
        membership,
        rolePermissionKeys: NO_KEYS,
      };
    }

    return {
      permissions: new PermissionContext({
        companyId,
        userId,
        membershipId: membership.id,
        membershipActive: membership.isActive,
        catalog,
        permissionKeys: projection.effectivePermissionKeys,
      }),
      membership,
      rolePermissionKeys: new Set(projection.rolePermissionKeys),
    };
  }

  static async execute(
    memberships: MembershipRepository,
    roles: RolePermissionReader,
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
        membership: null,
        rolePermissionKeys: NO_KEYS,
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
      return {
        permissions: new PermissionContext(member),
        membership,
        rolePermissionKeys: NO_KEYS,
      };
    }

    const assigned = await roles.findByIds(companyId, membership.roleIds);
    const rolePermissionKeys = resolveEffectivePermissions(membership, assigned);
    const disabledPermissionKeys = await companyPermissions.listDisabled(companyId);

    return {
      permissions: new PermissionContext({
        ...member,
        permissionKeys: [...rolePermissionKeys],
        disabledPermissionKeys,
      }),
      membership,
      rolePermissionKeys,
    };
  }
}

/** Una membresia sin roles no define claves; el conjunto vacio es el default seguro (D27). */
const NO_KEYS: ReadonlySet<string> = new Set<string>();
