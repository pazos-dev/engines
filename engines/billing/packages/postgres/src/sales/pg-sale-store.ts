import {
  Sale,
  SaleLine,
  type RevisionUpdateOutcome,
  type SaleFilter,
  type SaleInsertion,
  type SaleReader,
  type SaleWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import { writeSaleLines } from "./line-writer.js";
import {
  decodeCurrency,
  decodeDiscount,
  decodeLine,
  decodeParty,
  decodePolicy,
  decodeSaleStatus,
  encodeCalculation,
  encodeDiscount,
  encodeParty,
} from "./document-codec.js";

interface SaleRow {
  readonly id: string;
  readonly quote_id: string | null;
  readonly status: string;
  readonly revision: number;
  readonly party_id: string;
  readonly counterparty: unknown;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly prices_include_taxes: boolean;
  readonly rounding_mode: string;
  readonly tax_timing: string;
  readonly global_discount: unknown;
  readonly calculation: unknown;
}

interface SaleLineRow {
  readonly sale_id: string;
  readonly line_id: string;
  readonly position: number;
  readonly kind: string;
  readonly quantity: string;
  readonly line_data: unknown;
}

const SALE_COLUMNS = `id, quote_id, status, revision, party_id, counterparty,
  currency_code, currency_scale, prices_include_taxes, rounding_mode, tax_timing,
  global_discount, calculation`;

/** Repositorio Postgres de ventas con revision optimista, lineas y unicidad por presupuesto. */
export class PgSaleStore implements SaleReader, SaleWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(sale: Sale): Promise<SaleInsertion> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<{ readonly id: string }>(
      `insert into billing.sales
         (company_id, id, quote_id, status, revision, party_id, counterparty,
          currency_code, currency_scale, prices_include_taxes, rounding_mode,
          tax_timing, global_discount, calculation)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb)
       on conflict do nothing
       returning id`,
      [
        scope.companyId,
        sale.id,
        sale.quoteId,
        sale.status,
        sale.revision,
        sale.counterparty.partyId,
        JSON.stringify(encodeParty(sale.counterparty)),
        sale.currency.code,
        sale.currency.scale,
        sale.pricesIncludeTaxes,
        sale.roundingPolicy.mode,
        sale.roundingPolicy.taxTiming,
        sale.globalDiscount === null ? null : JSON.stringify(encodeDiscount(sale.globalDiscount)),
        JSON.stringify(encodeCalculation(sale.calculation)),
      ],
    );
    if ((rows.length ?? 0) === 1) {
      await writeSaleLines(this.#session, scope.companyId, sale.id, sale.lines);
      return { status: "inserted" };
    }
    if (sale.quoteId !== null) {
      const byQuote = await this.#session.query<{ readonly id: string }>(
        "select id from billing.sales where quote_id = $1 and company_id = $2 limit 1",
        [sale.quoteId, scope.companyId],
      );
      const existing = byQuote.rows[0];
      if (existing !== undefined) {
        return { status: "quoteAlreadyConverted", saleId: existing.id };
      }
    }
    const byId = await this.#session.query<{ readonly id: string }>(
      "select id from billing.sales where id = $1 and company_id = $2",
      [sale.id, scope.companyId],
    );
    if (byId.rows[0] !== undefined) {
      return { status: "idTaken" };
    }
    throw BillingPostgresError.invalidRow("sale insert conflicted without a visible row");
  }

  async update(sale: Sale, expectedRevision: number): Promise<RevisionUpdateOutcome> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.sales
          set quote_id = $3,
              status = $4,
              revision = $5,
              party_id = $6,
              counterparty = $7::jsonb,
              currency_code = $8,
              currency_scale = $9,
              prices_include_taxes = $10,
              rounding_mode = $11,
              tax_timing = $12,
              global_discount = $13::jsonb,
              calculation = $14::jsonb,
              updated_at = now()
        where company_id = $1 and id = $2 and revision = $15`,
      [
        scope.companyId,
        sale.id,
        sale.quoteId,
        sale.status,
        sale.revision,
        sale.counterparty.partyId,
        JSON.stringify(encodeParty(sale.counterparty)),
        sale.currency.code,
        sale.currency.scale,
        sale.pricesIncludeTaxes,
        sale.roundingPolicy.mode,
        sale.roundingPolicy.taxTiming,
        sale.globalDiscount === null ? null : JSON.stringify(encodeDiscount(sale.globalDiscount)),
        JSON.stringify(encodeCalculation(sale.calculation)),
        expectedRevision,
      ],
    );
    if ((updated.rowCount ?? 0) !== 1) {
      const exists = await this.#session.query(
        "select 1 from billing.sales where company_id = $1 and id = $2",
        [scope.companyId, sale.id],
      );
      return (exists.rowCount ?? 0) === 0 ? "notFound" : "revisionConflict";
    }
    await this.#session.query(
      "delete from billing.sale_lines where company_id = $1 and sale_id = $2",
      [scope.companyId, sale.id],
    );
    await writeSaleLines(this.#session, scope.companyId, sale.id, sale.lines);
    return "updated";
  }

  async findById(id: string): Promise<Sale | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<SaleRow>(
      `select ${SALE_COLUMNS} from billing.sales where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await this.#loadLines([row.id]);
    return mapSale(row, lines.get(row.id) ?? []);
  }

  async findByQuoteId(quoteId: string): Promise<Sale | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<SaleRow>(
      `select ${SALE_COLUMNS} from billing.sales where quote_id = $1`,
      [quoteId],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await this.#loadLines([row.id]);
    return mapSale(row, lines.get(row.id) ?? []);
  }

  async list(filter: SaleFilter, after: string | null, limit: number): Promise<readonly Sale[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${values.length}`);
    }
    if (filter.status !== undefined) {
      values.push(filter.status);
      conditions.push(`status = $${values.length}`);
    }
    if (filter.partyId !== undefined) {
      values.push(filter.partyId);
      conditions.push(`party_id = $${values.length}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<SaleRow>(
      `select ${SALE_COLUMNS} from billing.sales
       ${where}
       order by id asc
       limit $${values.length}`,
      values,
    );
    if (rows.length === 0) {
      return [];
    }
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapSale(row, lines.get(row.id) ?? []));
  }

  async #loadLines(saleIds: readonly string[]): Promise<Map<string, readonly SaleLine[]>> {
    const { rows } = await this.#session.query<SaleLineRow>(
      `select sale_id, line_id, position, kind, quantity, line_data
         from billing.sale_lines
        where sale_id = any($1::text[])
        order by sale_id asc, position asc`,
      [saleIds],
    );
    const grouped = new Map<string, SaleLine[]>();
    for (const row of rows) {
      const line = new SaleLine(decodeLine(row.line_data));
      const list = grouped.get(row.sale_id);
      if (list === undefined) {
        grouped.set(row.sale_id, [line]);
      } else {
        list.push(line);
      }
    }
    return grouped;
  }
}

function mapSale(row: SaleRow, lines: readonly SaleLine[]): Sale {
  const globalDiscount =
    row.global_discount === null || row.global_discount === undefined
      ? null
      : decodeDiscount(row.global_discount);
  return new Sale({
    id: row.id,
    quoteId: row.quote_id,
    status: decodeSaleStatus(row.status),
    revision: row.revision,
    counterparty: decodeParty(row.counterparty),
    currency: decodeCurrency(row.currency_code, row.currency_scale),
    pricesIncludeTaxes: row.prices_include_taxes,
    roundingPolicy: decodePolicy({ mode: row.rounding_mode, taxTiming: row.tax_timing }),
    globalDiscount,
    lines,
  });
}
