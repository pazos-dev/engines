import {
  Quote,
  QuoteError,
  QuoteLine,
  type QuoteReader,
  type QuoteWriter,
  type QuoteFilter,
  type RevisionUpdateOutcome,
} from "@pazos-dev/billing-core";

import type { PgSession } from "../pg/index.js";
import {
  decodeCurrency,
  decodeDirection,
  decodeDiscount,
  decodeLine,
  decodeParty,
  decodePolicy,
  decodeQuoteSnapshot,
  decodeQuoteStatus,
  encodeCalculation,
  encodeDiscount,
  encodeParty,
  encodeQuoteSnapshot,
  requireDate,
} from "./document-codec.js";
import { writeQuoteLines } from "./line-writer.js";

interface QuoteRow {
  readonly id: string;
  readonly direction: string;
  readonly status: string;
  readonly revision: number;
  readonly party_id: string;
  readonly counterparty: unknown;
  readonly currency_code: string;
  readonly currency_scale: number;
  readonly prices_include_taxes: boolean;
  readonly valid_until: Date | string | null;
  readonly rounding_mode: string;
  readonly tax_timing: string;
  readonly global_discount: unknown;
  readonly calculation: unknown;
}

interface QuoteLineRow {
  readonly quote_id: string;
  readonly line_id: string;
  readonly position: number;
  readonly kind: string;
  readonly quantity: string;
  readonly line_data: unknown;
}

const QUOTE_COLUMNS = `id, direction, status, revision, party_id, counterparty,
  currency_code, currency_scale, prices_include_taxes, valid_until,
  rounding_mode, tax_timing, global_discount, calculation`;

/** Repositorio Postgres de presupuestos con revision optimista, lineas y snapshots historicos. */
export class PgQuoteStore implements QuoteReader, QuoteWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(quote: Quote): Promise<void> {
    const scope = this.#session.requireScope();
    try {
      await this.#session.query(
        `insert into billing.quotes
           (company_id, id, direction, status, revision, party_id, counterparty,
            currency_code, currency_scale, prices_include_taxes, valid_until,
            rounding_mode, tax_timing, global_discount, calculation)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11::timestamptz,
                 $12, $13, $14::jsonb, $15::jsonb)`,
        [
          scope.companyId,
          quote.id,
          quote.direction,
          quote.status,
          quote.revision,
          quote.counterparty.partyId,
          JSON.stringify(encodeParty(quote.counterparty)),
          quote.currency.code,
          quote.currency.scale,
          quote.pricesIncludeTaxes,
          quote.validUntil === null ? null : quote.validUntil.toISOString(),
          quote.roundingPolicy.mode,
          quote.roundingPolicy.taxTiming,
          quote.globalDiscount === null
            ? null
            : JSON.stringify(encodeDiscount(quote.globalDiscount)),
          JSON.stringify(encodeCalculation(quote.calculation)),
        ],
      );
    } catch (error) {
      if (errorCode(error) === "23505") {
        throw QuoteError.alreadyExists(quote.id);
      }
      throw error;
    }
    await writeQuoteLines(this.#session, scope.companyId, quote.id, quote.lines);
  }

  async update(quote: Quote, expectedRevision: number): Promise<RevisionUpdateOutcome> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.quotes
          set direction = $3,
              status = $4,
              revision = $5,
              party_id = $6,
              counterparty = $7::jsonb,
              currency_code = $8,
              currency_scale = $9,
              prices_include_taxes = $10,
              valid_until = $11::timestamptz,
              rounding_mode = $12,
              tax_timing = $13,
              global_discount = $14::jsonb,
              calculation = $15::jsonb,
              updated_at = now()
        where id = $1 and revision = $2 and company_id = $16`,
      [
        quote.id,
        expectedRevision,
        quote.direction,
        quote.status,
        quote.revision,
        quote.counterparty.partyId,
        JSON.stringify(encodeParty(quote.counterparty)),
        quote.currency.code,
        quote.currency.scale,
        quote.pricesIncludeTaxes,
        quote.validUntil === null ? null : quote.validUntil.toISOString(),
        quote.roundingPolicy.mode,
        quote.roundingPolicy.taxTiming,
        quote.globalDiscount === null ? null : JSON.stringify(encodeDiscount(quote.globalDiscount)),
        JSON.stringify(encodeCalculation(quote.calculation)),
        scope.companyId,
      ],
    );
    if ((updated.rowCount ?? 0) !== 1) {
      const exists = await this.#session.query(
        "select 1 from billing.quotes where id = $1 and company_id = $2",
        [quote.id, scope.companyId],
      );
      return (exists.rowCount ?? 0) === 0 ? "notFound" : "revisionConflict";
    }
    await this.#session.query(
      "delete from billing.quote_lines where company_id = $1 and quote_id = $2",
      [scope.companyId, quote.id],
    );
    await writeQuoteLines(this.#session, scope.companyId, quote.id, quote.lines);
    return "updated";
  }

  async archiveRevision(quote: Quote): Promise<void> {
    const scope = this.#session.requireScope();
    await this.#session.query(
      `insert into billing.quote_revisions
         (company_id, quote_id, revision, status, snapshot)
       values ($1, $2, $3, $4, $5::jsonb)
       on conflict (company_id, quote_id, revision) do nothing`,
      [
        scope.companyId,
        quote.id,
        quote.revision,
        quote.status,
        JSON.stringify(encodeQuoteSnapshot(quote)),
      ],
    );
  }

  async findById(id: string): Promise<Quote | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<QuoteRow>(
      `select ${QUOTE_COLUMNS} from billing.quotes where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await this.#loadLines([row.id]);
    return mapQuote(row, lines.get(row.id) ?? []);
  }

  async list(filter: QuoteFilter, after: string | null, limit: number): Promise<readonly Quote[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${values.length}`);
    }
    if (filter.direction !== undefined) {
      values.push(filter.direction);
      conditions.push(`direction = $${values.length}`);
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
    const { rows } = await this.#session.query<QuoteRow>(
      `select ${QUOTE_COLUMNS} from billing.quotes
       ${where}
       order by id asc
       limit $${values.length}`,
      values,
    );
    if (rows.length === 0) {
      return [];
    }
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapQuote(row, lines.get(row.id) ?? []));
  }

  async findRevision(id: string, revision: number): Promise<Quote | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<{ readonly snapshot: unknown }>(
      `select snapshot from billing.quote_revisions
        where quote_id = $1 and revision = $2`,
      [id, revision],
    );
    const row = rows[0];
    return row === undefined ? null : decodeQuoteSnapshot(row.snapshot);
  }

  async listRevisions(id: string): Promise<readonly Quote[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<{ readonly snapshot: unknown }>(
      `select snapshot from billing.quote_revisions
        where quote_id = $1
        order by revision asc`,
      [id],
    );
    return rows.map((row) => decodeQuoteSnapshot(row.snapshot));
  }

  async #loadLines(quoteIds: readonly string[]): Promise<Map<string, readonly QuoteLine[]>> {
    const { rows } = await this.#session.query<QuoteLineRow>(
      `select quote_id, line_id, position, kind, quantity, line_data
         from billing.quote_lines
        where quote_id = any($1::text[])
        order by quote_id asc, position asc`,
      [quoteIds],
    );
    const grouped = new Map<string, QuoteLine[]>();
    for (const row of rows) {
      const line = new QuoteLine(decodeLine(row.line_data));
      const list = grouped.get(row.quote_id);
      if (list === undefined) {
        grouped.set(row.quote_id, [line]);
      } else {
        list.push(line);
      }
    }
    return grouped;
  }
}

function mapQuote(row: QuoteRow, lines: readonly QuoteLine[]): Quote {
  const globalDiscount =
    row.global_discount === null || row.global_discount === undefined
      ? null
      : decodeDiscount(row.global_discount);
  return new Quote({
    id: row.id,
    direction: decodeDirection(row.direction),
    status: decodeQuoteStatus(row.status),
    revision: row.revision,
    counterparty: decodeParty(row.counterparty),
    currency: decodeCurrency(row.currency_code, row.currency_scale),
    pricesIncludeTaxes: row.prices_include_taxes,
    validUntil:
      row.valid_until === null ? null : requireDate(row.valid_until, "quotes.valid_until"),
    roundingPolicy: decodePolicy({ mode: row.rounding_mode, taxTiming: row.tax_timing }),
    globalDiscount,
    lines,
  });
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
