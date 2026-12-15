import type { Role } from "../../domain/role/index.js";
import { CompanyId, RoleId } from "../../domain/shared/index.js";
import type { RoleRepository } from "./ports.js";
import { requireCompanyRole } from "./role-reads.js";

/** La baja de un rol propio de la compania (S13, S16, D20). */
export interface DeleteRoleInput {
  readonly companyId: string;
  readonly roleId: string;
}

/**
 * El rol que se borro.
 *
 * Se devuelve la instancia —y no `void`— para que el evento de T13 (`RoleDeleted`) tenga nombre y
 * compania sin volver a leer una fila que ya no existe.
 */
export interface DeleteRoleResult {
  readonly role: Role;
}

/**
 * Borrar un rol propio (S13, S16, D20).
 *
 * El veredicto **no** se decide aca: lo da el agregado con `Role.assertCanBeDeleted(memberCount)`, que
 * es donde vive D20 —un rol de sistema no se borra y un rol en uso pide reasignar primero—. El caso de
 * uso aporta lo unico que el agregado no puede saber: cuantos miembros lo usan, por `countMembers`.
 * Por eso el error de un rol en uso **nombra el numero**: el owner reasigna a esos miembros y vuelve a
 * intentar.
 *
 * **Riesgo anotado para T14**: el conteo y el borrado son dos viajes, y una asignacion concurrente
 * entre los dos dejaria borrar un rol en uso. El adaptador tiene que colapsarlos —`DELETE` con la
 * condicion de que no exista `membership_role`, o el conteo bajo el mismo bloqueo de compania de
 * D16/D24— y la clave foranea compuesta de D35 es la ultima red: el `DELETE` falla si quedo una fila.
 */
export class DeleteRole {
  private constructor() {}

  static async execute(roles: RoleRepository, input: DeleteRoleInput): Promise<DeleteRoleResult> {
    const companyId = new CompanyId(input.companyId);
    const roleId = new RoleId(input.roleId);

    const role = await requireCompanyRole(roles, companyId, roleId);
    const memberCount = await roles.countMembers(companyId, roleId);

    role.assertCanBeDeleted(memberCount);

    await roles.delete(companyId, roleId);

    return { role };
  }
}
