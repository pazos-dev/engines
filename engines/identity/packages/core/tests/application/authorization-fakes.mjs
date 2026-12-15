import { CompanyId, Role, RoleId } from "../../dist/index.js";

/**
 * Dobles funcionales de la autorizacion (D9): roles de una compania y permisos que la compania
 * desactivo. Viven aparte de `company-fakes.mjs` por el mismo motivo que ese archivo vive aparte de
 * `fakes.mjs` —el tope de lineas que mira el linter— y porque son puertos de otra area.
 *
 * `lastQuery` guarda con que compania se pregunto. Un caso de uso que lea roles sin decir de que
 * compania esta leyendo cruza el limite entre inquilinos (D35, L15), y eso no se ve en el resultado:
 * se ve en la consulta.
 */

/** Un rol armado por el dominio. Los ids entran como strings y aca se envuelven (D23). */
export function buildRole({
  id = "r-1",
  companyId = "c-1",
  name = id,
  isSystem,
  permissionKeys,
} = {}) {
  return new Role({
    id: new RoleId(id),
    companyId: new CompanyId(companyId),
    name,
    isSystem,
    permissionKeys,
  });
}

/**
 * Roles en memoria, por id (el adaptador tambien reemplaza por id al actualizar).
 *
 * `memberships` es el doble de membresias del mismo mundo: es de donde `countMembers` cuenta las
 * filas de `membership_role` de un rol, sin mirar el estado de la membresia (D20: una membresia dada
 * de baja sigue apuntando al rol y sigue impidiendo borrarlo).
 */
export function createRoleRepository(initial = [], { memberships, journal } = {}) {
  const items = new Map(initial.map((role) => [role.id.value, role]));
  const calls = {
    listByCompany: 0,
    findById: 0,
    findByIds: 0,
    insert: 0,
    update: 0,
    delete: 0,
    countMembers: 0,
  };
  const lastQuery = {
    listByCompany: undefined,
    findById: undefined,
    findByIds: undefined,
    delete: undefined,
    countMembers: undefined,
  };

  return {
    calls,
    lastQuery,
    size: () => items.size,
    all: () => [...items.values()],
    byId: (value) => items.get(typeof value === "string" ? value : value.value) ?? null,
    async listByCompany(companyId) {
      calls.listByCompany += 1;
      lastQuery.listByCompany = companyId.value;

      return [...items.values()].filter((role) => role.companyId.value === companyId.value);
    },
    /** Un rol suelto, por id **y** por compania: el de otra compania con el mismo id no existe (D35). */
    async findById(companyId, roleId) {
      calls.findById += 1;
      lastQuery.findById = { companyId: companyId.value, roleId: roleId.value };
      const role = items.get(roleId.value);

      return role !== undefined && role.companyId.value === companyId.value ? role : null;
    },
    /** Lee por id **y** por compania, como el `(company_id, role_id)` de D35. */
    async findByIds(companyId, roleIds) {
      calls.findByIds += 1;
      lastQuery.findByIds = { companyId: companyId.value, roleIds: roleIds.map((id) => id.value) };
      const wanted = new Set(roleIds.map((roleId) => roleId.value));

      return [...items.values()].filter(
        (role) => role.companyId.value === companyId.value && wanted.has(role.id.value),
      );
    },
    async insert(role) {
      calls.insert += 1;
      journal?.push("role.insert");
      items.set(role.id.value, role);
    },
    async update(role) {
      calls.update += 1;

      if (!items.has(role.id.value)) {
        return;
      }

      items.set(role.id.value, role);
    },
    async delete(companyId, roleId) {
      calls.delete += 1;
      lastQuery.delete = { companyId: companyId.value, roleId: roleId.value };
      const role = items.get(roleId.value);

      if (role !== undefined && role.companyId.value === companyId.value) {
        items.delete(roleId.value);
      }
    },
    async countMembers(companyId, roleId) {
      calls.countMembers += 1;
      lastQuery.countMembers = { companyId: companyId.value, roleId: roleId.value };

      return (memberships?.all() ?? []).filter(
        (membership) =>
          membership.companyId.value === companyId.value && membership.hasRole(roleId),
      ).length;
    },
  };
}

/**
 * Los permisos que una compania desactivo (`company_disabled_permission`, D21/D35).
 *
 * `disabled` es la lista inicial de pares `{ companyId, permissionKey }`. Desactivar nunca borra el
 * permiso del catalogo: agrega una fila aca, y volver a habilitar la quita. El catalogo no se entera.
 */
export function createCompanyPermissionRepository(initial = []) {
  const byCompany = new Map();
  const calls = { listDisabled: 0, disable: 0, enable: 0 };

  for (const { companyId, permissionKey } of initial) {
    const keys = byCompany.get(companyId) ?? new Set();
    keys.add(permissionKey);
    byCompany.set(companyId, keys);
  }

  return {
    calls,
    disabled: (companyId) => [...(byCompany.get(companyId.value) ?? [])].toSorted(),
    async listDisabled(companyId) {
      calls.listDisabled += 1;

      return [...(byCompany.get(companyId.value) ?? [])].toSorted();
    },
    async disable(companyId, permissionKey) {
      calls.disable += 1;
      const keys = byCompany.get(companyId.value) ?? new Set();
      keys.add(permissionKey.value);
      byCompany.set(companyId.value, keys);
    },
    async enable(companyId, permissionKey) {
      calls.enable += 1;
      byCompany.get(companyId.value)?.delete(permissionKey.value);
    },
  };
}

/** Una fila de `permission` como la deja el adaptador: lo minimo para decidir el plan (D28). */
export function storedPermission(key, { status = "active", disableable = true, replaces } = {}) {
  return replaces === undefined
    ? { key, status, disableable }
    : { key, status, disableable, replaces };
}

/**
 * La tabla `permission` en memoria (D28, D42).
 *
 * `apply` escribe el plan **entero** y de una vez, como el adaptador: inserta, actualiza, retira y migra
 * las asignaciones. No decide nada; si una prueba necesita que el plan cambie, cambia el catalogo o la
 * tabla, nunca el doble.
 *
 * `assignments` es `role_permission` en chiquito —dos roles que tienen dos claves—, y existe solo para
 * poder afirmar que el renombre **migra** en vez de borrar: una clave retirada conserva sus asignaciones
 * (D21).
 */
export function createPermissionRepository(
  initial = [],
  { assignments = [], journal: sharedJournal } = {},
) {
  const rows = new Map(initial.map((row) => [row.key, { ...row }]));
  const roles = new Map(assignments.map(([roleId, keys]) => [roleId, new Set(keys)]));
  const calls = { listStored: 0, apply: 0 };
  const applied = [];
  const journal = sharedJournal ?? [];

  return {
    calls,
    applied,
    journal,
    rows: () => [...rows.values()].toSorted((left, right) => left.key.localeCompare(right.key)),
    row: (key) => rows.get(key) ?? null,
    keysOf: (roleId) => [...(roles.get(roleId) ?? [])].toSorted(),
    async listStored() {
      calls.listStored += 1;
      journal.push("listStored");

      return [...rows.values()].map((row) => ({ ...row }));
    },
    async apply(plan) {
      calls.apply += 1;
      applied.push(plan);
      journal.push("apply");

      for (const insertion of plan.insert) {
        rows.set(insertion.key, { ...insertion, status: "active" });
      }

      for (const update of plan.update) {
        rows.set(update.key, { ...update });
      }

      for (const { from, to } of plan.reassign) {
        for (const keys of roles.values()) {
          if (!keys.delete(from)) {
            continue;
          }

          keys.add(to);
        }
      }

      for (const key of plan.retire) {
        rows.set(key, { ...rows.get(key), status: "retired" });
      }
    },
  };
}

/**
 * La unidad de trabajo de la sincronizacion (D28): solo abre y cierra, y anota el orden.
 *
 * Es lo unico que hace falta para ver si la lectura del plan y su escritura comparten transaccion: si el
 * caso de uso leyera afuera, el `listStored` caeria antes del `open` en el `journal`.
 */
export function createPermissionUnitOfWork({ journal } = {}) {
  const calls = { run: 0 };

  return {
    calls,
    async run(work) {
      calls.run += 1;
      journal?.push("transaction:open");

      try {
        return await work();
      } finally {
        journal?.push("transaction:close");
      }
    },
  };
}
