import { CompanyId, Role, RoleId } from "../../dist/index.js";

/**
 * Doble funcional minimo de `CompanyRoleReader`: roles por id **y** compania, como el
 * `(company_id, role_id)` de D35.
 */
export function createRoleReader(
  initial = [{ id: "r-member" }, { id: "r-accountant" }, { id: "r-owner" }],
  { companyId = "company-1" } = {},
) {
  const roles = new Map(
    initial.map((row) => [
      row.id,
      new Role({
        id: new RoleId(row.id),
        companyId: new CompanyId(row.companyId ?? companyId),
        name: row.id,
      }),
    ]),
  );
  const calls = { findByIds: 0 };

  return {
    calls,
    async findByIds(scopeCompanyId, roleIds) {
      calls.findByIds += 1;
      const wanted = new Set(roleIds.map((roleId) => roleId.value));

      return [...roles.values()].filter(
        (role) => role.companyId.equals(scopeCompanyId) && wanted.has(role.id.value),
      );
    },
  };
}
