import {
  CompanyId,
  Membership,
  MembershipId,
  RoleId,
  UserId,
  type MembershipInsertion,
  type MembershipRepository,
  type MembershipStatus,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface MembershipRow {
  readonly id: string;
  readonly company_id: string;
  readonly user_id: string;
  readonly status: MembershipStatus;
  readonly role_ids: readonly string[];
}

/**
 * La membresia con sus roles en una sola lectura (L11): `membership_role` se agrega con `array_agg` en
 * lugar de pedir una fila por rol. `membership(company_id, id)` y `membership(company_id, user_id)` son
 * los dos unicos de D35, asi que las tres lecturas son de indice.
 */
const MEMBERSHIP_COLUMNS = `m.id, m.company_id, m.user_id, m.status,
  coalesce(array_agg(mr.role_id order by mr.role_id) filter (where mr.role_id is not null), '{}') as role_ids`;

const MEMBERSHIP_GROUP_BY = "group by m.id, m.company_id, m.user_id, m.status, m.created_at";

const INSERT_ROLES = `insert into membership_role (company_id, membership_id, role_id)
  select $1, $2, unnest($3::uuid[])`;

const SELECT_ROLES =
  "select role_id from membership_role where company_id = $1 and membership_id = $2 order by role_id";

const DELETE_ROLES =
  "delete from membership_role where company_id = $1 and membership_id = $2 and role_id = any($3::uuid[])";

/**
 * El repositorio de membresias contra `membership` y `membership_role` (D3, S19, D35).
 *
 * Toda lectura dice de que compania esta leyendo: una membresia de otro inquilino con el mismo id no
 * existe, y las claves compuestas de D35 son las que lo sostienen aunque el codigo se olvide.
 *
 * `insert` guarda la membresia y sus roles. Que un usuario tenga una sola membresia por compania lo
 * impone `membership(company_id, user_id)`; el adaptador **no** captura ese `23505`: la carrera entre dos
 * altas simultaneas termina en el error del unico de la base, que es el que nombra el hecho (L24 dejo
 * anotado que el puerto devuelve `void` y que la carrera se reporta aca). Lo mismo vale para un rol de
 * otra compania: la clave foranea compuesta de `membership_role` la rechaza el motor.
 *
 * `update` escribe el estado de la fila y difea `membership_role` (A13): lee el conjunto guardado,
 * borra solo los roles que salieron e inserta solo los que entraron, con sentencias parametrizadas.
 * El agregado sigue devolviendo la lista completa; el adaptador la compara contra la fila para no
 * reescribir roles intactos. Todo corre en la transaccion del llamador (la unidad de trabajo de la
 * compania en `assignRole`/`revokeRole`) y falla si la membresia no existe.
 */
export class PgMembershipRepository implements MembershipRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async listByCompany(companyId: CompanyId): Promise<readonly Membership[]> {
    const { rows } = await this.#database.query<MembershipRow>(
      `select ${MEMBERSHIP_COLUMNS}
       from membership m
       left join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       where m.company_id = $1
       ${MEMBERSHIP_GROUP_BY}
       order by m.created_at, m.id`,
      [companyId.value],
    );

    return rows.map(toMembership);
  }

  async listByUser(userId: UserId): Promise<readonly Membership[]> {
    const { rows } = await this.#database.query<MembershipRow>(
      `select ${MEMBERSHIP_COLUMNS}
       from membership m
       left join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       where m.user_id = $1
       ${MEMBERSHIP_GROUP_BY}
       order by m.created_at, m.id`,
      [userId.value],
    );

    return rows.map(toMembership);
  }

  /** Alias del puerto `MembershipReader` del login: mismo hecho, nombre de la otra lectura. */
  async inactiveUserIdsByCompany(companyId: CompanyId): Promise<readonly UserId[]> {
    const { rows } = await this.#database.query<{ user_id: string }>(
      `select distinct m.user_id
         from membership m
         join "user" u on u.id = m.user_id
        where m.company_id = $1 and m.status = 'active' and u.status <> 'active'`,
      [companyId.value],
    );

    return rows.map((row) => new UserId(row.user_id));
  }

  async findByUserAndCompany(companyId: CompanyId, userId: UserId): Promise<Membership | null> {
    return this.findByCompanyAndUser(companyId, userId);
  }

  async findByCompanyAndUser(companyId: CompanyId, userId: UserId): Promise<Membership | null> {
    const { rows } = await this.#database.query<MembershipRow>(
      `select ${MEMBERSHIP_COLUMNS}
       from membership m
       left join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       where m.company_id = $1 and m.user_id = $2
       ${MEMBERSHIP_GROUP_BY}`,
      [companyId.value, userId.value],
    );

    const [row] = rows;

    return row === undefined ? null : toMembership(row);
  }

  async findById(companyId: CompanyId, membershipId: MembershipId): Promise<Membership | null> {
    const { rows } = await this.#database.query<MembershipRow>(
      `select ${MEMBERSHIP_COLUMNS}
       from membership m
       left join membership_role mr
         on mr.company_id = m.company_id and mr.membership_id = m.id
       where m.company_id = $1 and m.id = $2
       ${MEMBERSHIP_GROUP_BY}`,
      [companyId.value, membershipId.value],
    );

    const [row] = rows;

    return row === undefined ? null : toMembership(row);
  }

  async insert(membership: Membership): Promise<MembershipInsertion> {
    const { rows } = await this.#database.query<{ id: string }>(
      `insert into membership (id, company_id, user_id, status)
       values ($1, $2, $3, $4)
       on conflict (company_id, user_id) do nothing
       returning id`,
      [membership.id.value, membership.companyId.value, membership.userId.value, membership.status],
    );

    if (rows.length === 0) {
      const existing = await this.findByCompanyAndUser(membership.companyId, membership.userId);

      if (existing === null) {
        throw new RecordVanishedError(
          "membership",
          `${membership.companyId.value}/${membership.userId.value}`,
        );
      }

      return { status: "alreadyExists", membership: existing };
    }

    await this.#writeRoles(membership);

    return { status: "inserted" };
  }

  async update(membership: Membership): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update membership set status = $3 where company_id = $1 and id = $2`,
      [membership.companyId.value, membership.id.value, membership.status],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError(
        "membership",
        `${membership.companyId.value}/${membership.id.value}`,
      );
    }

    await this.#diffRoles(membership);
  }

  async #writeRoles(membership: Membership): Promise<void> {
    if (membership.roleIds.length === 0) {
      return;
    }

    await this.#database.query(INSERT_ROLES, [
      membership.companyId.value,
      membership.id.value,
      membership.roleIds.map((roleId) => roleId.value),
    ]);
  }

  async #diffRoles(membership: Membership): Promise<void> {
    const { rows } = await this.#database.query<{ role_id: string }>(SELECT_ROLES, [
      membership.companyId.value,
      membership.id.value,
    ]);
    const current = new Set(rows.map((row) => row.role_id));
    const next = new Set(membership.roleIds.map((roleId) => roleId.value));
    const removed = [...current].filter((roleId) => !next.has(roleId)).toSorted();
    const added = [...next].filter((roleId) => !current.has(roleId)).toSorted();

    if (removed.length > 0) {
      await this.#database.query(DELETE_ROLES, [
        membership.companyId.value,
        membership.id.value,
        removed,
      ]);
    }

    if (added.length > 0) {
      await this.#database.query(INSERT_ROLES, [
        membership.companyId.value,
        membership.id.value,
        added,
      ]);
    }
  }
}

function toMembership(row: MembershipRow): Membership {
  return new Membership({
    id: new MembershipId(row.id),
    companyId: new CompanyId(row.company_id),
    userId: new UserId(row.user_id),
    status: row.status,
    roleIds: row.role_ids.map((roleId) => new RoleId(roleId)),
  });
}
