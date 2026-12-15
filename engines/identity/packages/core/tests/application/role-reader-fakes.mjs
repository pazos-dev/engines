import { CompanyId, Role, RoleId } from "../../dist/index.js";

/**
 * Doble funcional minimo de `CompanyRoleReader`: roles por id **y** compania, como el
 * `(company_id, role_id)` de D35.
 *
 * `permissionKeys` es lo que la guarda anti-escalada lee (A2, D23): sin claves declaradas el rol no
 * concede nada y toda entrega queda dentro del actor, asi que las pruebas que necesitan una negativa
 * por escalada tienen que poder armar el rol como lo armaria el dominio.
 */
export function createRoleReader(
  initial = [{ id: "r-member" }, { id: "r-accountant" }, { id: "r-owner" }],
  { companyId = "company-1" } = {},
) {
  const toRole = (row) =>
    new Role({
      id: new RoleId(row.id),
      companyId: new CompanyId(row.companyId ?? companyId),
      name: row.name ?? row.id,
      isSystem: row.isSystem,
      permissionKeys: row.permissionKeys,
    });
  const roles = new Map(initial.map((row) => [row.id, toRole(row)]));
  const calls = { findByIds: 0 };

  return {
    calls,
    set(row) {
      roles.set(row.id, toRole(row));
    },
    remove(id) {
      roles.delete(id);
    },
    async findByIds(scopeCompanyId, roleIds) {
      calls.findByIds += 1;
      const wanted = new Set(roleIds.map((roleId) => roleId.value));

      return [...roles.values()].filter(
        (role) => role.companyId.equals(scopeCompanyId) && wanted.has(role.id.value),
      );
    },
  };
}
