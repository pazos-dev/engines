import {
  FiscalAddress,
  FiscalIdentification,
  Party,
  PartyApplicationError,
  PartyId,
  type PartyKind,
  type PartyPage,
  type PartyRepository,
  type PartyRole,
  type PartySearchQuery,
} from "@pazos-dev/party-core";
import type { Pool, PoolClient } from "pg";

import { PartyPostgresError } from "./errors.js";

export interface PartyCompanyScope {
  readonly companyId: string;
  readonly actorId?: string;
}

interface PartyRow {
  readonly company_id: string;
  readonly id: string;
  readonly kind: PartyKind;
  readonly name: string;
  readonly tax_id_type: "RUT" | "CI";
  readonly tax_id_value: string;
  readonly addresses: unknown;
  readonly tax_condition: string | null;
  readonly contact_email: string | null;
  readonly contact_phone: string | null;
  readonly roles: unknown;
  readonly default_price_list_id: string | null;
  readonly active: boolean;
}

const COLUMNS =
  "company_id, id, kind, name, tax_id_type, tax_id_value, addresses, tax_condition, " +
  "contact_email, contact_phone, roles, default_price_list_id, active";
const UNIQUE_TAX_ID = "party_tax_id_unique";

/**
 * Repositorio Postgres de terceros para el ambito de una empresa.
 *
 * El pool se comparte, pero el adaptador se construye con el `CompanyScope` de la operacion: cada
 * metodo abre una transaccion y fija `app.company_id` antes de consultar, asi RLS acota lectura y
 * escritura y la conexion vuelve al pool sin contexto (docs/multiempresa.md).
 */
export class PostgresPartyRepository implements PartyRepository {
  readonly #pool: Pool;
  readonly #companyId: string;

  constructor(pool: Pool, scope: PartyCompanyScope) {
    if (
      typeof scope !== "object" ||
      scope === null ||
      typeof scope.companyId !== "string" ||
      scope.companyId.trim().length === 0
    ) {
      throw PartyPostgresError.invalidScope("company scope needs a non-empty companyId");
    }
    this.#pool = pool;
    this.#companyId = scope.companyId.trim();
  }

  async save(party: Party): Promise<void> {
    await this.#withCompany(async (client) => {
      try {
        await client.query(
          `insert into party.party (${COLUMNS})
           values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12, $13)
           on conflict (company_id, id) do update set
             kind = excluded.kind,
             name = excluded.name,
             tax_id_type = excluded.tax_id_type,
             tax_id_value = excluded.tax_id_value,
             addresses = excluded.addresses,
             tax_condition = excluded.tax_condition,
             contact_email = excluded.contact_email,
             contact_phone = excluded.contact_phone,
             roles = excluded.roles,
             default_price_list_id = excluded.default_price_list_id,
             active = excluded.active`,
          [
            this.#companyId,
            party.id.value,
            party.kind,
            party.name,
            party.taxId.type,
            party.taxId.value,
            JSON.stringify(party.addresses.map((address) => address.toJSON())),
            party.taxCondition ?? null,
            party.contactEmail ?? null,
            party.contactPhone ?? null,
            JSON.stringify(party.roles),
            party.defaultPriceListId ?? null,
            party.active,
          ],
        );
      } catch (error) {
        if (isUniqueTaxIdViolation(error)) throw PartyApplicationError.taxIdTaken();
        throw error;
      }
    });
  }

  async findById(id: PartyId): Promise<Party | null> {
    return this.#withCompany(async (client) => {
      const { rows } = await client.query<PartyRow>(
        `select ${COLUMNS} from party.party where id = $1`,
        [id.value],
      );
      const row = rows[0];
      return row === undefined ? null : toParty(row);
    });
  }

  async findByIds(ids: readonly PartyId[]): Promise<readonly Party[]> {
    if (ids.length === 0) return [];

    return this.#withCompany(async (client) => {
      const { rows } = await client.query<PartyRow>(
        `select ${COLUMNS} from party.party where id = any($1::text[])`,
        [ids.map((id) => id.value)],
      );
      const byId = new Map(rows.map((row) => [row.id, toParty(row)]));
      const found: Party[] = [];
      for (const id of ids) {
        const party = byId.get(id.value);
        if (party !== undefined) found.push(party);
      }
      return found;
    });
  }

  async search(query: PartySearchQuery): Promise<PartyPage> {
    return this.#withCompany(async (client) => {
      const conditions: string[] = [];
      const values: unknown[] = [];

      if (!(query.includeInactive ?? false)) conditions.push("active");
      if (query.name !== undefined) {
        values.push(query.name.toLowerCase());
        conditions.push(`strpos(lower(name), $${values.length}) > 0`);
      }
      if (query.taxId !== undefined) {
        values.push(query.taxId.type, query.taxId.value);
        conditions.push(`tax_id_type = $${values.length - 1} and tax_id_value = $${values.length}`);
      }
      if (query.cursor !== undefined) {
        values.push(query.cursor.value);
        conditions.push(`id > $${values.length}`);
      }
      values.push(query.limit + 1);

      const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
      const { rows } = await client.query<PartyRow>(
        `select ${COLUMNS} from party.party${where} order by id limit $${values.length}`,
        values,
      );

      const items = rows.slice(0, query.limit).map(toParty);
      const last = items.at(-1);
      return {
        items,
        nextCursor: rows.length > query.limit && last !== undefined ? last.id : null,
      };
    });
  }

  async #withCompany<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.company_id', $1, true)", [this.#companyId]);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

function toParty(row: PartyRow): Party {
  try {
    if (!Array.isArray(row.addresses) || !Array.isArray(row.roles)) {
      throw new Error("addresses and roles must be arrays");
    }
    return Party.create({
      id: PartyId.from(row.id),
      kind: row.kind,
      name: row.name,
      taxId: FiscalIdentification.fromJSON({ type: row.tax_id_type, value: row.tax_id_value }),
      addresses: row.addresses.map((address) => FiscalAddress.fromJSON(address)),
      ...(row.tax_condition !== null ? { taxCondition: row.tax_condition } : {}),
      ...(row.contact_email !== null ? { contactEmail: row.contact_email } : {}),
      ...(row.contact_phone !== null ? { contactPhone: row.contact_phone } : {}),
      roles: row.roles as readonly PartyRole[],
      ...(row.default_price_list_id !== null
        ? { defaultPriceListId: row.default_price_list_id }
        : {}),
      active: row.active,
    });
  } catch (error) {
    throw PartyPostgresError.invalidRow(
      `could not rebuild party ${row.id} from its row: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isUniqueTaxIdViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    error.constraint === UNIQUE_TAX_ID
  );
}
