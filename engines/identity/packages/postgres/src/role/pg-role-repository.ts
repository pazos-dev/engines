import { CompanyId, Role, RoleId, type RoleRepository } from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface RoleRow {
  readonly id: string;
  readonly company_id: string;
  readonly name: string;
  readonly is_system: boolean;
  readonly permission_keys: readonly string[];
}

/**
 * Un rol con sus claves en una sola lectura (L11): `role_permission` se agrega con `array_agg` en lugar
 * de pedir una fila por clave. `role(company_id, id)` es el destino de las claves foraneas compuestas de
 * D35, asi que las tres lecturas son de indice.
 */
const ROLE_COLUMNS = `r.id, r.company_id, r.name, r.is_system,
  coalesce(array_agg(rp.permission_key order by rp.permission_key)
    filter (where rp.permission_key is not null), '{}') as permission_keys`;

const ROLE_GROUP_BY = "group by r.id, r.company_id, r.name, r.is_system";

const INSERT_PERMISSIONS = `insert into role_permission (company_id, role_id, permission_key)
  select $1, $2, unnest($3::text[])`;

const SELECT_PERMISSIONS =
  "select permission_key from role_permission where company_id = $1 and role_id = $2 order by permission_key";

const DELETE_PERMISSIONS =
  "delete from role_permission where company_id = $1 and role_id = $2 and permission_key = any($3::text[])";

const DELETE_ALL_PERMISSIONS = "delete from role_permission where company_id = $1 and role_id = $2";

/**
 * El repositorio de roles contra `role` y `role_permission` (D17, S13, D20, D35).
 *
 * Toda lectura pide la compania, incluso `findByIds`: los ids de rol no son globales y dos filas con el
 * mismo id en inquilinos distintos no se mezclan aunque el codigo se olvide de filtrar (D35, L15).
 *
 * `insert` escribe el rol junto con su conjunto completo de claves. `update` difea
 * `role_permission` (A13): borra solo las claves que salieron e inserta solo las que entraron, con
 * sentencias parametrizadas; una clave que el catalogo no registro la rechaza la clave foranea de
 * `role_permission` contra `permission(key)` y el adaptador no la valida dos veces.
 *
 * `delete` borra primero todas las claves del rol y despues el rol, y ese orden no es libre: la
 * clave foranea de `role_permission` no tiene cascada a proposito (D41), asi que el rol no se puede
 * borrar con sus claves adentro. El par de sentencias pertenece a la transaccion que abre la unidad
 * de trabajo de la compania —`DeleteRole` corre adentro (L28)—; fuera de ella, un borrado que la
 * clave de `membership_role` rechaza dejaria al rol sin sus claves. Si el rol todavia tiene miembros,
 * el motor lo rechaza y el error se propaga tal cual: es el hecho que el caso de uso ya explico antes
 * de intentar (S16, D20).
 *
 * `countMembers` cuenta **asignaciones** de `membership_role` y no miembros activos, porque una membresia
 * dada de baja sigue apuntando al rol y su clave foranea compuesta sigue ahi. Es un `COUNT`, no filas
 * traidas para contarlas.
 */
export class PgRoleRepository implements RoleRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async listByCompany(companyId: CompanyId): Promise<readonly Role[]> {
    const { rows } = await this.#database.query<RoleRow>(
      `select ${ROLE_COLUMNS}
       from role r
       left join role_permission rp on rp.company_id = r.company_id and rp.role_id = r.id
       where r.company_id = $1
       ${ROLE_GROUP_BY}
       order by r.name`,
      [companyId.value],
    );

    return rows.map(toRole);
  }

  async findById(companyId: CompanyId, roleId: RoleId): Promise<Role | null> {
    const found = await this.findByIds(companyId, [roleId]);

    return found[0] ?? null;
  }

  async findByIds(companyId: CompanyId, roleIds: readonly RoleId[]): Promise<readonly Role[]> {
    if (roleIds.length === 0) {
      return [];
    }

    const { rows } = await this.#database.query<RoleRow>(
      `select ${ROLE_COLUMNS}
       from role r
       left join role_permission rp on rp.company_id = r.company_id and rp.role_id = r.id
       where r.company_id = $1 and r.id = any($2::uuid[])
       ${ROLE_GROUP_BY}
       order by r.name`,
      [companyId.value, roleIds.map((roleId) => roleId.value)],
    );

    return rows.map(toRole);
  }

  async countMembers(companyId: CompanyId, roleId: RoleId): Promise<number> {
    const { rows } = await this.#database.query<{ count: number }>(
      `select count(*)::int as count from membership_role where company_id = $1 and role_id = $2`,
      [companyId.value, roleId.value],
    );

    return rows[0]?.count ?? 0;
  }

  async insert(role: Role): Promise<void> {
    await this.#database.query(
      `insert into role (id, company_id, name, is_system) values ($1, $2, $3, $4)`,
      [role.id.value, role.companyId.value, role.name, role.isSystem],
    );

    await this.#writePermissions(role);
  }

  async update(role: Role): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update role set name = $3, is_system = $4 where company_id = $1 and id = $2`,
      [role.companyId.value, role.id.value, role.name, role.isSystem],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("role", `${role.companyId.value}/${role.id.value}`);
    }

    await this.#diffPermissions(role);
  }

  async delete(companyId: CompanyId, roleId: RoleId): Promise<void> {
    await this.#database.query(DELETE_ALL_PERMISSIONS, [companyId.value, roleId.value]);

    const { rowCount } = await this.#database.query(
      "delete from role where company_id = $1 and id = $2",
      [companyId.value, roleId.value],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("role", `${companyId.value}/${roleId.value}`);
    }
  }

  async #writePermissions(role: Role): Promise<void> {
    if (role.permissionKeys.length === 0) {
      return;
    }

    await this.#database.query(INSERT_PERMISSIONS, [
      role.companyId.value,
      role.id.value,
      [...role.permissionKeys],
    ]);
  }

  async #diffPermissions(role: Role): Promise<void> {
    const { rows } = await this.#database.query<{ permission_key: string }>(SELECT_PERMISSIONS, [
      role.companyId.value,
      role.id.value,
    ]);
    const current = new Set(rows.map((row) => row.permission_key));
    const next = new Set(role.permissionKeys);
    const removed = [...current].filter((key) => !next.has(key)).toSorted();
    const added = [...next].filter((key) => !current.has(key)).toSorted();

    if (removed.length > 0) {
      await this.#database.query(DELETE_PERMISSIONS, [
        role.companyId.value,
        role.id.value,
        removed,
      ]);
    }

    if (added.length > 0) {
      await this.#database.query(INSERT_PERMISSIONS, [role.companyId.value, role.id.value, added]);
    }
  }
}

function toRole(row: RoleRow): Role {
  return new Role({
    id: new RoleId(row.id),
    companyId: new CompanyId(row.company_id),
    name: row.name,
    isSystem: row.is_system,
    permissionKeys: row.permission_keys,
  });
}
