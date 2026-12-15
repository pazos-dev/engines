import type { Role } from "../../domain/role/index.js";
import type { CompanyId, RoleId } from "../../domain/shared/index.js";
import type { ActorContext } from "../authorization/actor-context.js";
import { RoleManagementError } from "../authorization/errors.js";
import { RoleGrantRules } from "../authorization/role-grant-rules.js";
import { MembershipManagementError } from "./errors.js";
import type { CompanyRoleReader } from "./ports.js";

/**
 * Validar que todos los role ids de una escritura existan en la compania (S17, D35).
 *
 * La lectura es una sola por escritura y trae solo roles de la compania pedida. Si falta alguno se
 * rechaza con el primero ausente en el orden de entrada: la escritura no puede guardar referencias
 * que la clave foranea compuesta `(company_id, role_id)` de D35 no aceptaria despues.
 *
 * Devuelve los roles encontrados porque quien entrega un rol necesita ademas **que concede**: la guarda
 * anti-escalada compara conjuntos de claves y para eso hace falta la lectura que esta funcion ya hizo
 * (A2, D23). Devolverlos evita una segunda lectura de las mismas filas.
 */
export async function requireCompanyRoles(
  roles: CompanyRoleReader,
  companyId: CompanyId,
  roleIds: readonly RoleId[],
): Promise<readonly Role[]> {
  if (roleIds.length === 0) {
    return [];
  }

  const found = await roles.findByIds(companyId, roleIds);
  const known = new Set(
    found.filter((role) => role.companyId.equals(companyId)).map((role) => role.id.value),
  );
  const missing = roleIds.find((roleId) => !known.has(roleId.value));

  if (missing !== undefined) {
    throw MembershipManagementError.roleNotFound(companyId, missing);
  }

  // El adaptador ya filtra por compania; el caso de uso no lo da por hecho: lo que no es de esta
  // compania no entra a la guarda ni al rol que se entrega (D35, L15).
  return found.filter((role) => role.companyId.equals(companyId));
}

/**
 * A2/A3: los roles que se entregan tienen que ser alcanzables por el actor y su ownership tiene que
 * estar gobernado por un owner activo.
 *
 * Es la misma decision que toma `AssignRole`, y por eso es la misma guarda y los mismos errores: un
 * rol que excede al actor se rechaza por escalada de claves (D23) y el rol `owner` se rechaza —aunque
 * las claves alcancen— cuando quien lo entrega no gobierna el ownership (A3). Si el alta de un miembro
 * o una invitacion usaran una regla propia, la escalada volveria por el camino que no se reviso.
 */
export function requireGrantableRoles(
  roles: readonly Role[],
  actor: ActorContext,
  ownerRoleId: RoleId,
): void {
  for (const role of roles) {
    if (!RoleGrantRules.isWithinActorPermissions(role.permissionKeys, actor.permissions)) {
      throw RoleManagementError.escalationDenied(role.name);
    }

    if (
      RoleGrantRules.isOwnershipRole(role.id, ownerRoleId) &&
      !actor.canGovernOwners(ownerRoleId)
    ) {
      throw RoleManagementError.ownershipGrantRequiresOwner(role.name);
    }
  }
}

/**
 * A3/S9: que roles puede prometer una invitacion.
 *
 * Es la guarda del alta mas una negativa propia: el rol `owner` no se invita **nunca**, ni siquiera
 * desde la membresia de un owner activo. Una invitacion no es una asignacion —el que la acepta no paso
 * por ninguna regla del ownership y el que la emitio puede haber sido degradado antes de la
 * aceptacion—, asi que conceder el gobierno a un correo que todavia no es nadie es el camino que A3
 * cierra (T11 persiste quien invito, y hasta entonces la unica respuesta segura es que no).
 *
 * Se mira primero el ownership y despues las claves porque la negativa del gobierno no depende de los
 * permisos de nadie: es una regla del rol, no del actor.
 */
export function requireInvitableRoles(
  roles: readonly Role[],
  actor: ActorContext,
  ownerRoleId: RoleId,
): void {
  requireNotOwnershipRoles(roles, ownerRoleId);
  requireGrantableRoles(roles, actor, ownerRoleId);
}

/**
 * A3/S9: el rol `owner` no se promete nunca, ni siquiera por una invitacion vieja sin emisor
 * persistido. La regla se comparte con `requireInvitableRoles` para que emitir, reenviar y aceptar
 * no tengan tres definiciones distintas de lo mismo.
 */
export function requireNotOwnershipRoles(roles: readonly Role[], ownerRoleId: RoleId): void {
  for (const role of roles) {
    if (RoleGrantRules.isOwnershipRole(role.id, ownerRoleId)) {
      throw RoleManagementError.ownershipRoleNotInvitable(role.name);
    }
  }
}
