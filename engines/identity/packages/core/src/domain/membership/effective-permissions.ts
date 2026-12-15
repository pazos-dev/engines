import type { Role } from "../role/role.js";
import type { Membership } from "./membership.js";

/**
 * Permisos efectivos de una membresia (S19, D27): la union de las claves de los roles que tiene
 * asignados, en un `Set` de claves opacas.
 *
 * Se resuelve una vez por request (L11): quien autoriza recibe el `Set` ya armado y `can()` consulta
 * ahi, no una query por permiso. La interseccion con el catalogo habilitado por la compania la hace
 * la capa de aplicacion (T4/T11); el estado de la membresia tampoco se filtra aca, porque negar por
 * estado es decision de la autorizacion (D29).
 */
export function resolveEffectivePermissions(
  membership: Membership,
  roles: readonly Role[],
): ReadonlySet<string> {
  const assigned = new Set(membership.roleIds.map((roleId) => roleId.value));
  const permissions = new Set<string>();

  for (const role of roles) {
    // Un rol de otra compania con el mismo id no concede nada: los ids no son globales y el limite
    // entre inquilinos no se cruza ni por error.
    if (!role.companyId.equals(membership.companyId)) {
      continue;
    }

    if (!assigned.has(role.id.value)) {
      continue;
    }

    for (const permissionKey of role.permissionKeys) {
      permissions.add(permissionKey);
    }
  }

  return permissions;
}
