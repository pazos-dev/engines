import type { Role } from "../../domain/role/index.js";
import type { CompanyId, RoleId } from "../../domain/shared/index.js";
import { RoleManagementError } from "./errors.js";
import type { RoleRepository } from "./ports.js";

/**
 * El rol de la compania, o el error con nombre.
 *
 * Toda lectura del CRUD de roles pasa por aca porque la pregunta es la misma en los cuatro casos de uso
 * —crear no lee, editar, borrar, asignar y quitar si— y la respuesta tambien: un rol que no esta **en
 * esa compania** no esta. Un `null` que cada caso de uso traduzca a su manera es como se termina con
 * dos "no existe" distintos para el mismo hecho.
 *
 * La compania entra siempre (D35): los ids no son globales, y el rol de otro inquilino con el mismo id
 * no es alcanzable ni por error (L15).
 */
export async function requireCompanyRole(
  roles: RoleRepository,
  companyId: CompanyId,
  roleId: RoleId,
): Promise<Role> {
  const role = await roles.findById(companyId, roleId);

  if (role === null) {
    throw RoleManagementError.notFound(companyId, roleId);
  }

  return role;
}
