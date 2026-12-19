import {
  FiscalAddress,
  FiscalIdentification,
  Party,
  PartyApplicationError,
  PartyId,
  foldPartyName,
  type PartyKind,
  type PartyPage,
  type PartyRepository,
  type PartyRole,
  type PartySearchQuery,
  type PartyState,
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

interface PartyRevisionRow extends PartyRow {
  readonly revision: number;
}

const COLUMNS =
  "company_id, id, kind, name, tax_id_type, tax_id_value, addresses, tax_condition, " +
  "contact_email, contact_phone, roles, default_price_list_id, active";
const UNIQUE_TAX_ID = "party_tax_id_unique";
const PRIMARY_KEY = "party_pkey";

/**
 * Repositorio Postgres de terceros para el ambito de una empresa.
 *
 * El pool se comparte, pero el adaptador se construye con el `CompanyScope` de la operacion: cada
 * metodo abre una transaccion y fija `app.company_id` antes de consultar, asi RLS acota lectura y
 * escritura y la conexion vuelve al pool sin contexto (docs/multiempresa.md).
 */
export class PostgresPartyRepository implements PartyRepository {
  readonly #pool: Pool | null;
  readonly #client: PoolClient | null;
  readonly #companyId: string;

  constructor(pool: Pool, scope: PartyCompanyScope);
  constructor(client: PoolClient, scope: PartyCompanyScope, sharedTransaction: true);
  constructor(source: Pool | PoolClient, scope: PartyCompanyScope, sharedTransaction = false) {
    this.#companyId = requireCompanyId(scope);
    if (sharedTransaction) {
      this.#pool = null;
      this.#client = source as PoolClient;
    } else {
      this.#pool = source as Pool;
      this.#client = null;
    }
  }

  /**
   * Adaptador dentro de una transaccion que abre y cierra el host: no hace BEGIN/COMMIT ni fija
   * `app.company_id`; exige que la transaccion compartida ya tenga el mismo ambito de empresa.
   * Sigue el patron de transaccion compartida del host (docs/multiempresa.md, D5/D17).
   */
  static onTransaction(client: PoolClient, scope: PartyCompanyScope): PostgresPartyRepository {
    return new PostgresPartyRepository(client, scope, true);
  }

  async insert(party: Party): Promise<void> {
    await this.#withCompany(async (client) => {
      try {
        await client.query(
          `insert into party.party (${COLUMNS}, name_folded)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::jsonb, $12, $13, $14)`,
          [...this.#params(party), foldPartyName(party.name)],
        );
      } catch (error) {
        throw this.#translate(error, party.id.value);
      }
    });
  }

  async update(party: Party, expectedRevision: number): Promise<void> {
    await this.#withCompany(async (client) => {
      try {
        const written = await client.query(
          `update party.party
              set kind = $2,
                  name = $3,
                  tax_id_type = $4,
                  tax_id_value = $5,
                  addresses = $6::jsonb,
                  tax_condition = $7,
                  contact_email = $8,
                  contact_phone = $9,
                  roles = $10::jsonb,
                  default_price_list_id = $11,
                  active = $12,
                  name_folded = $13,
                  revision = revision + 1
            where id = $1 and revision = $14`,
          [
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
            foldPartyName(party.name),
            expectedRevision,
          ],
        );

        if ((written.rowCount ?? 0) === 0) {
          const current = await client.query<{ revision: number }>(
            "select revision from party.party where id = $1",
            [party.id.value],
          );
          const row = current.rows[0];
          if (row === undefined) throw PartyApplicationError.notFound(party.id.value);
          throw PartyApplicationError.staleRevision(party.id.value, expectedRevision);
        }
      } catch (error) {
        throw this.#translate(error, party.id.value);
      }
    });
  }

  async stateOf(id: PartyId): Promise<PartyState | null> {
    return this.#withCompany(async (client) => {
      const { rows } = await client.query<PartyRevisionRow>(
        `select ${COLUMNS}, revision from party.party where id = $1`,
        [id.value],
      );
      const row = rows[0];
      return row === undefined ? null : { party: toParty(row), revision: row.revision };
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
        values.push(foldPartyName(query.name));
        conditions.push(`strpos(name_folded, $${values.length}) > 0`);
      }
      if (query.taxId !== undefined) {
        values.push(query.taxId.type, query.taxId.value);
        conditions.push(`tax_id_type = $${values.length - 1} and tax_id_value = $${values.length}`);
      }
      if (query.role !== undefined) {
        values.push(JSON.stringify([query.role]));
        conditions.push(`roles @> $${values.length}::jsonb`);
      }
      if (query.cursor !== undefined) {
        values.push(query.cursor.value);
        conditions.push(`id collate "C" > $${values.length} collate "C"`);
      }
      values.push(query.limit + 1);

      const where = conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`;
      const { rows } = await client.query<PartyRow>(
        `select ${COLUMNS} from party.party${where} order by id collate "C" limit $${values.length}`,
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

  #params(party: Party): unknown[] {
    return [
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
    ];
  }

  #translate(error: unknown, partyId: string): unknown {
    const constraint = uniqueViolationConstraint(error);
    if (constraint === UNIQUE_TAX_ID) return PartyApplicationError.taxIdTaken();
    if (constraint === PRIMARY_KEY) return PartyApplicationError.alreadyExists(partyId);
    return error;
  }

  async #withCompany<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (this.#client !== null) {
      const client = this.#client;
      const context = await client.query<{ company: string | null }>(
        "select current_setting('app.company_id', true) as company",
      );
      if (context.rows[0]?.company !== this.#companyId) {
        throw PartyPostgresError.invalidScope(
          "shared transaction company context does not match the adapter scope",
        );
      }
      return work(client);
    }

    const pool = this.#pool;
    if (pool === null) {
      throw PartyPostgresError.invalidScope("repository has no pool or shared transaction");
    }
    const client = await pool.connect();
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

function requireCompanyId(scope: PartyCompanyScope): string {
  if (
    typeof scope !== "object" ||
    scope === null ||
    typeof scope.companyId !== "string" ||
    scope.companyId.trim().length === 0
  ) {
    throw PartyPostgresError.invalidScope("company scope needs a non-empty companyId");
  }
  return scope.companyId.trim();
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

function uniqueViolationConstraint(error: unknown): string | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint" in error &&
    typeof error.constraint === "string"
  ) {
    return error.constraint;
  }
  return null;
}
