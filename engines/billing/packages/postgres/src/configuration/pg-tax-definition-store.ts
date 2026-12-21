import {
  TaxDefinition,
  TaxDefinitionError,
  type TaxDefinitionStore,
  type PurchaseTaxTreatment,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";

interface TaxDefinitionRow {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly rate: string;
  readonly purchase_treatment: string;
  readonly valid_from: Date | string;
  readonly valid_until: Date | string | null;
  readonly version: number;
}

/** Definiciones tributarias versionadas sobre `billing.tax_definitions` con vigencia [from, until). */
export class PgTaxDefinitionStore implements TaxDefinitionStore {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async register(definition: TaxDefinition): Promise<void> {
    const scope = this.#session.requireScope();
    // Serializa altas del mismo codigo dentro de la empresa para que la vigencia no se solape.
    await this.#session.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
      `${scope.companyId}:${definition.code}`,
    ]);

    const validFrom = definition.validFrom.toISOString();
    const validUntil = definition.validUntil === null ? null : definition.validUntil.toISOString();
    const overlap = await this.#session.query(
      `select id from billing.tax_definitions
        where company_id = $1 and code = $2
          and valid_from < coalesce($4::timestamptz, 'infinity'::timestamptz)
          and coalesce(valid_until, 'infinity'::timestamptz) > $3::timestamptz
        limit 1`,
      [scope.companyId, definition.code, validFrom, validUntil],
    );
    if ((overlap.rowCount ?? 0) > 0) {
      throw TaxDefinitionError.validityOverlap(definition.code);
    }

    try {
      await this.#session.query(
        `insert into billing.tax_definitions
           (company_id, id, code, name, rate, purchase_treatment, valid_from, valid_until, version)
         values ($1, $2, $3, $4, $5::numeric, $6, $7::timestamptz, $8::timestamptz, $9)`,
        [
          scope.companyId,
          definition.id,
          definition.code,
          definition.name,
          encodeDecimal(definition.rate),
          definition.purchaseTreatment,
          validFrom,
          validUntil,
          definition.version,
        ],
      );
    } catch (error) {
      const code = postgresErrorCode(error);
      const constraint = postgresConstraint(error);
      if (code === "23505" && constraint === "tax_definitions_pkey") {
        throw TaxDefinitionError.duplicateId(definition.id);
      }
      if (code === "23505" && constraint === "tax_definitions_code_version_key") {
        throw TaxDefinitionError.duplicateVersion(definition.code, definition.version);
      }
      throw error;
    }
  }

  async list(): Promise<readonly TaxDefinition[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<TaxDefinitionRow>(
      `select id, code, name, rate, purchase_treatment, valid_from, valid_until, version
         from billing.tax_definitions
        order by code asc, version asc, id asc`,
    );
    return rows.map(mapDefinition);
  }

  async findValidByCode(code: string, at: Date): Promise<TaxDefinition | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<TaxDefinitionRow>(
      `select id, code, name, rate, purchase_treatment, valid_from, valid_until, version
         from billing.tax_definitions
        where code = $1
          and valid_from <= $2::timestamptz
          and (valid_until is null or valid_until > $2::timestamptz)
        order by version desc, id asc
        limit 1`,
      [code, at.toISOString()],
    );
    const row = rows[0];
    return row === undefined ? null : mapDefinition(row);
  }

  async findValidAt(at: Date): Promise<readonly TaxDefinition[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<TaxDefinitionRow>(
      `select id, code, name, rate, purchase_treatment, valid_from, valid_until, version
         from billing.tax_definitions
        where valid_from <= $1::timestamptz
          and (valid_until is null or valid_until > $1::timestamptz)
        order by code asc, version asc, id asc`,
      [at.toISOString()],
    );
    return rows.map(mapDefinition);
  }
}

function mapDefinition(row: TaxDefinitionRow): TaxDefinition {
  if (row.purchase_treatment !== "credit" && row.purchase_treatment !== "cost") {
    throw BillingPostgresError.invalidRow(
      `unexpected purchase treatment ${row.purchase_treatment}`,
    );
  }
  const purchaseTreatment: PurchaseTaxTreatment = row.purchase_treatment;
  return new TaxDefinition({
    id: row.id,
    code: row.code,
    name: row.name,
    rate: decodeDecimal(row.rate),
    purchaseTreatment,
    validFrom: toDate(row.valid_from, "valid_from"),
    validUntil: row.valid_until === null ? null : toDate(row.valid_until, "valid_until"),
    version: row.version,
  });
}

function toDate(value: Date | string, field: string): Date {
  const parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw BillingPostgresError.invalidStoredValue(field, `invalid timestamp ${String(value)}`);
  }
  return parsed;
}

function postgresErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const { code } = error as { readonly code: unknown };
  return typeof code === "string" ? code : undefined;
}

function postgresConstraint(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("constraint" in error)) {
    return undefined;
  }
  const { constraint } = error as { readonly constraint: unknown };
  return typeof constraint === "string" ? constraint : undefined;
}
