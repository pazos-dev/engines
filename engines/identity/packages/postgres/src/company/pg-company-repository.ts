import {
  Company,
  CompanyId,
  CompanySettings,
  Slug,
  type CompanyInsertion,
  type CompanyRepository,
  type CompanyStatus,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";
import { RecordVanishedError } from "../pg/index.js";

interface CompanyRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: CompanyStatus;
}

const COMPANY_COLUMNS = "id, name, slug, status";

/**
 * El repositorio de companias contra la tabla `company` (D3, S2, D35).
 *
 * `insert` es un alta y no un upsert: reemplazar a la compania que ya tiene ese slug convertiria un
 * choque de identidad en un cambio silencioso de dueno. El choque lo decide el unico de la base y el
 * puerto lo informa como `slugTaken` con la fila guardada, para que el caso de uso lo traduzca a su
 * propio error. `settings` se escribe solo por `updateSettings`, con el jsonb que el value object ya
 * valido (D14, D42).
 *
 * `update` reemplaza una fila ya guardada —es la escritura de las transiciones de D30— y falla si no
 * toco ninguna: cambiar el estado de una compania que no existe es un hecho que nunca ocurrio.
 * `updateName` y `updateSettings` son escrituras estrechas: no pisan el resto de las columnas.
 */
export class PgCompanyRepository implements CompanyRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async findById(companyId: CompanyId): Promise<Company | null> {
    const { rows } = await this.#database.query<CompanyRow>(
      `select ${COMPANY_COLUMNS} from company where id = $1`,
      [companyId.value],
    );

    const [row] = rows;

    return row === undefined ? null : toCompany(row);
  }

  async findBySlug(slug: Slug): Promise<Company | null> {
    const { rows } = await this.#database.query<CompanyRow>(
      `select ${COMPANY_COLUMNS} from company where slug = $1`,
      [slug.value],
    );

    const [row] = rows;

    return row === undefined ? null : toCompany(row);
  }

  async findSettings(companyId: CompanyId): Promise<CompanySettings | null> {
    const { rows } = await this.#database.query<{ readonly settings: unknown }>(
      "select settings from company where id = $1",
      [companyId.value],
    );

    const [row] = rows;

    if (row === undefined || row.settings === null || row.settings === undefined) {
      return null;
    }

    return CompanySettings.fromJSON(row.settings);
  }

  async insert(company: Company): Promise<CompanyInsertion> {
    const { rows } = await this.#database.query<{ id: string }>(
      `insert into company (id, name, slug, status)
       values ($1, $2, $3, $4)
       on conflict (slug) do nothing
       returning id`,
      [company.id.value, company.name, company.slug.value, company.status],
    );

    if (rows.length === 1) {
      return { status: "inserted" };
    }

    const stored = await this.findBySlug(company.slug);

    if (stored === null) {
      throw new RecordVanishedError("company", company.slug.value);
    }

    return { status: "slugTaken", company: stored };
  }

  async update(company: Company): Promise<void> {
    const { rowCount } = await this.#database.query(
      `update company set name = $2, slug = $3, status = $4 where id = $1`,
      [company.id.value, company.name, company.slug.value, company.status],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("company", company.id.value);
    }
  }

  async updateName(companyId: CompanyId, name: string): Promise<void> {
    const { rowCount } = await this.#database.query("update company set name = $2 where id = $1", [
      companyId.value,
      name,
    ]);

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("company", companyId.value);
    }
  }

  async updateSettings(companyId: CompanyId, settings: CompanySettings): Promise<void> {
    const { rowCount } = await this.#database.query(
      "update company set settings = $2::identity_settings where id = $1",
      [companyId.value, JSON.stringify(settings.toJSON())],
    );

    if ((rowCount ?? 0) !== 1) {
      throw new RecordVanishedError("company", companyId.value);
    }
  }
}

function toCompany(row: CompanyRow): Company {
  return new Company({
    id: new CompanyId(row.id),
    name: row.name,
    slug: new Slug(row.slug),
    status: row.status,
  });
}
