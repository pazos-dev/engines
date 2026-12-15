import {
  type CompanyId,
  type MembershipExistenceReader,
  type SeatUsageQueries,
  type UserId,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

/**
 * El conteo de asientos ocupados (S10/A9): un `COUNT(*)` de membresias activas y suspendidas.
 *
 * `membership_company_status_idx` cubre `(company_id, status)` y deja el conteo en una lectura de
 * indice. No hidrata filas ni roles: el caso de uso solo necesita el numero. Las suspendidas ocupan
 * cupo (D26) y las dadas de baja no.
 */
export class PgSeatUsageQueries implements SeatUsageQueries {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async countOccupied(companyId: CompanyId): Promise<number> {
    const { rows } = await this.#database.query<{ count: number }>(
      `select count(*)::int as count from membership
       where company_id = $1 and status in ('active', 'suspended')`,
      [companyId.value],
    );

    return rows[0]?.count ?? 0;
  }
}

/**
 * La existencia de una membresia por compania y usuario (S10/A9).
 *
 * `membership_company_user_uk` de D35 contesta con un `EXISTS` de indice, sin traer la fila ni sus
 * roles. Incluye cualquier estado: una membresia dada de baja conserva su fila (D41), asi que sigue
 * existiendo para el unico y para el rechazo del alta o de la aceptacion.
 */
export class PgMembershipExistenceReader implements MembershipExistenceReader {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async existsByCompanyAndUser(companyId: CompanyId, userId: UserId): Promise<boolean> {
    const { rows } = await this.#database.query<{ present: boolean }>(
      `select exists(
         select 1 from membership where company_id = $1 and user_id = $2
       ) as present`,
      [companyId.value, userId.value],
    );

    return rows[0]?.present === true;
  }
}
