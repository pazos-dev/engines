import type { CompanyId, RoleId } from "../../domain/shared/index.js";
import { MembershipManagementError } from "./errors.js";
import type { CompanyRoleReader } from "./ports.js";

/**
 * Validar que todos los role ids de una escritura existan en la compania (S17, D35).
 *
 * La lectura es una sola por escritura y trae solo roles de la compania pedida. Si falta alguno se
 * rechaza con el primero ausente en el orden de entrada: la escritura no puede guardar referencias
 * que la clave foranea compuesta `(company_id, role_id)` de D35 no aceptaria despues.
 */
export async function requireCompanyRoles(
  roles: CompanyRoleReader,
  companyId: CompanyId,
  roleIds: readonly RoleId[],
): Promise<void> {
  if (roleIds.length === 0) {
    return;
  }

  const found = await roles.findByIds(companyId, roleIds);
  const known = new Set(
    found.filter((role) => role.companyId.equals(companyId)).map((role) => role.id.value),
  );
  const missing = roleIds.find((roleId) => !known.has(roleId.value));

  if (missing !== undefined) {
    throw MembershipManagementError.roleNotFound(companyId, missing);
  }
}
