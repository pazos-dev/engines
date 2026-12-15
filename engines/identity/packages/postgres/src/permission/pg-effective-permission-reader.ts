import {
  CompanyId,
  Membership,
  MembershipId,
  RoleId,
  UserId,
  type EffectivePermissionsProjection,
  type EffectivePermissionReader,
  type MembershipStatus,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

interface EffectivePermissionRow {
  readonly id: string;
  readonly company_id: string;
  readonly user_id: string;
  readonly status: MembershipStatus;
  readonly role_ids: readonly string[];
  readonly role_permission_keys: readonly string[];
  readonly permission_keys: readonly string[];
}

/**
 * La proyeccion agregada de S12/T15: una sola consulta resuelve membresia, roles y permisos.
 *
 * El viaje unico reemplaza tres lecturas separadas (`membership` con sus roles, `role` por ids con
 * `role_permission`, y `company_disabled_permission`) y devuelve:
 *
 * - los datos de la membresia y sus `role_ids` para reconstruir el agregado;
 * - `role_permission_keys`: la union cruda de `role_permission` de los roles asignados, incluidas
 *   claves retiradas o desactivadas, que es la comparacion que necesita la guarda anti-escalada;
 * - `permission_keys`: la union efectiva, unida a `permission` con `status = 'active'` y menos las
 *   filas de `company_disabled_permission` de esa compania (D21, D28).
 *
 * Todos los joins llevan `company_id` para no cruzar el limite entre inquilinos (D35); devuelve
 * `null` cuando el usuario no tiene membresia en la compania, sin hidratar nada mas.
 */
export class PgEffectivePermissionReader implements EffectivePermissionReader {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findByCompanyAndUser(
    companyId: CompanyId,
    userId: UserId,
  ): Promise<EffectivePermissionsProjection | null> {
    const { rows } = await this.#database.query<EffectivePermissionRow>(
      `select m.id, m.company_id, m.user_id, m.status,
         coalesce(array_agg(distinct mr.role_id order by mr.role_id)
           filter (where mr.role_id is not null), '{}') as role_ids,
         coalesce(array_agg(distinct rp.permission_key order by rp.permission_key)
           filter (where rp.permission_key is not null), '{}') as role_permission_keys,
         coalesce(array_agg(distinct rp.permission_key order by rp.permission_key)
           filter (
             where rp.permission_key is not null
               and p.status = 'active'
               and cdp.permission_key is null
           ), '{}') as permission_keys
       from membership m
       left join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       left join role_permission rp
         on rp.company_id = mr.company_id and rp.role_id = mr.role_id
       left join permission p
         on p.key = rp.permission_key
       left join company_disabled_permission cdp
         on cdp.company_id = m.company_id and cdp.permission_key = rp.permission_key
       where m.company_id = $1 and m.user_id = $2
       group by m.id, m.company_id, m.user_id, m.status`,
      [companyId.value, userId.value],
    );
    const [row] = rows;

    if (row === undefined) {
      return null;
    }

    return {
      membership: new Membership({
        id: new MembershipId(row.id),
        companyId: new CompanyId(row.company_id),
        userId: new UserId(row.user_id),
        status: row.status,
        roleIds: row.role_ids.map((roleId) => new RoleId(roleId)),
      }),
      rolePermissionKeys: row.role_permission_keys,
      effectivePermissionKeys: row.permission_keys,
    };
  }
}
