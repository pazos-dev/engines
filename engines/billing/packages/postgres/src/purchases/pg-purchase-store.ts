import {
  Purchase,
  PurchaseLine,
  type PurchaseFilter,
  type PurchaseInsertion,
  type PurchaseReader,
  type PurchaseWriter,
  type RevisionUpdateOutcome,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import type { PgSession } from "../pg/index.js";
import {
  decodeCurrency,
  decodeDiscount,
  decodeParty,
  decodePolicy,
  encodeCalculation,
  encodeDiscount,
  encodeParty,
} from "../sales/document-codec.js";
import {
  decodeCostComponents,
  decodePurchaseLine,
  decodePurchaseStatus,
  encodeCostBreakdown,
  encodeCostComponent,
} from "./purchase-codec.js";
import { writePurchaseLines } from "./purchase-line-writer.js";

interface PurchaseRow {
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
  readonly cost_components: unknown;
  readonly calculation: unknown;
  readonly cost_breakdown: unknown;
}

interface PurchaseLineRow {
  readonly purchase_id: string;
  readonly line_id: string;
  readonly position: number;
  readonly kind: string;
  readonly quantity: string;
  readonly line_data: unknown;
}

const PURCHASE_COLUMNS = `id, quote_id, status, revision, party_id, counterparty,
  currency_code, currency_scale, prices_include_taxes, rounding_mode, tax_timing,
  global_discount, cost_components, calculation, cost_breakdown`;

/** Repositorio Postgres de compras con revision optimista, lineas y unicidad por presupuesto. */
export class PgPurchaseStore implements PurchaseReader, PurchaseWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async insert(purchase: Purchase): Promise<PurchaseInsertion> {
    const scope = this.#session.requireScope();
    const { rows } = await this.#session.query<{ readonly id: string }>(
      `insert into billing.purchases
         (company_id, id, quote_id, status, revision, party_id, counterparty,
          currency_code, currency_scale, prices_include_taxes, rounding_mode,
          tax_timing, global_discount, cost_components, calculation, cost_breakdown)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13::jsonb,
               $14::jsonb, $15::jsonb, $16::jsonb)
       on conflict do nothing
       returning id`,
      [
        scope.companyId,
        purchase.id,
        purchase.quoteId,
        purchase.status,
        purchase.revision,
        purchase.counterparty.partyId,
        JSON.stringify(encodeParty(purchase.counterparty)),
        purchase.currency.code,
        purchase.currency.scale,
        purchase.pricesIncludeTaxes,
        purchase.roundingPolicy.mode,
        purchase.roundingPolicy.taxTiming,
        purchase.globalDiscount === null
          ? null
          : JSON.stringify(encodeDiscount(purchase.globalDiscount)),
        JSON.stringify(purchase.costComponents.map(encodeCostComponent)),
        JSON.stringify(encodeCalculation(purchase.calculation)),
        JSON.stringify(encodeCostBreakdown(purchase.costBreakdown)),
      ],
    );
    if ((rows.length ?? 0) === 1) {
      await writePurchaseLines(this.#session, scope.companyId, purchase.id, purchase.lines);
      return { status: "inserted" };
    }
    if (purchase.quoteId !== null) {
      const byQuote = await this.#session.query<{ readonly id: string }>(
        "select id from billing.purchases where quote_id = $1 and company_id = $2 limit 1",
        [purchase.quoteId, scope.companyId],
      );
      const existing = byQuote.rows[0];
      if (existing !== undefined) {
        return { status: "quoteAlreadyConverted", purchaseId: existing.id };
      }
    }
    const byId = await this.#session.query<{ readonly id: string }>(
      "select id from billing.purchases where id = $1 and company_id = $2",
      [purchase.id, scope.companyId],
    );
    if (byId.rows[0] !== undefined) {
      return { status: "idTaken" };
    }
    throw BillingPostgresError.invalidRow("purchase insert conflicted without a visible row");
  }

  async update(purchase: Purchase, expectedRevision: number): Promise<RevisionUpdateOutcome> {
    const scope = this.#session.requireScope();
    const updated = await this.#session.query(
      `update billing.purchases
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
              cost_components = $14::jsonb,
              calculation = $15::jsonb,
              cost_breakdown = $16::jsonb,
              updated_at = now()
        where company_id = $1 and id = $2 and revision = $17`,
      [
        scope.companyId,
        purchase.id,
        purchase.quoteId,
        purchase.status,
        purchase.revision,
        purchase.counterparty.partyId,
        JSON.stringify(encodeParty(purchase.counterparty)),
        purchase.currency.code,
        purchase.currency.scale,
        purchase.pricesIncludeTaxes,
        purchase.roundingPolicy.mode,
        purchase.roundingPolicy.taxTiming,
        purchase.globalDiscount === null
          ? null
          : JSON.stringify(encodeDiscount(purchase.globalDiscount)),
        JSON.stringify(purchase.costComponents.map(encodeCostComponent)),
        JSON.stringify(encodeCalculation(purchase.calculation)),
        JSON.stringify(encodeCostBreakdown(purchase.costBreakdown)),
        expectedRevision,
      ],
    );
    if ((updated.rowCount ?? 0) !== 1) {
      const exists = await this.#session.query(
        "select 1 from billing.purchases where company_id = $1 and id = $2",
        [scope.companyId, purchase.id],
      );
      return (exists.rowCount ?? 0) === 0 ? "notFound" : "revisionConflict";
    }
    await this.#session.query(
      "delete from billing.purchase_lines where company_id = $1 and purchase_id = $2",
      [scope.companyId, purchase.id],
    );
    await writePurchaseLines(this.#session, scope.companyId, purchase.id, purchase.lines);
    return "updated";
  }

  async findById(id: string): Promise<Purchase | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<PurchaseRow>(
      `select ${PURCHASE_COLUMNS} from billing.purchases where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await this.#loadLines([row.id]);
    return mapPurchase(row, lines.get(row.id) ?? []);
  }

  async findByQuoteId(quoteId: string): Promise<Purchase | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<PurchaseRow>(
      `select ${PURCHASE_COLUMNS} from billing.purchases where quote_id = $1`,
      [quoteId],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await this.#loadLines([row.id]);
    return mapPurchase(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: PurchaseFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly Purchase[]> {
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
    const { rows } = await this.#session.query<PurchaseRow>(
      `select ${PURCHASE_COLUMNS} from billing.purchases
       ${where}
       order by id asc
       limit $${values.length}`,
      values,
    );
    if (rows.length === 0) {
      return [];
    }
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapPurchase(row, lines.get(row.id) ?? []));
  }

  async #loadLines(purchaseIds: readonly string[]): Promise<Map<string, readonly PurchaseLine[]>> {
    const { rows } = await this.#session.query<PurchaseLineRow>(
      `select purchase_id, line_id, position, kind, quantity, line_data
         from billing.purchase_lines
        where purchase_id = any($1::text[])
        order by purchase_id asc, position asc`,
      [purchaseIds],
    );
    const grouped = new Map<string, PurchaseLine[]>();
    for (const row of rows) {
      const line = new PurchaseLine(decodePurchaseLine(row.line_data));
      const list = grouped.get(row.purchase_id);
      if (list === undefined) {
        grouped.set(row.purchase_id, [line]);
      } else {
        list.push(line);
      }
    }
    return grouped;
  }
}

function mapPurchase(row: PurchaseRow, lines: readonly PurchaseLine[]): Purchase {
  const globalDiscount =
    row.global_discount === null || row.global_discount === undefined
      ? null
      : decodeDiscount(row.global_discount);
  return new Purchase({
    id: row.id,
    quoteId: row.quote_id,
    status: decodePurchaseStatus(row.status),
    revision: row.revision,
    counterparty: decodeParty(row.counterparty),
    currency: decodeCurrency(row.currency_code, row.currency_scale),
    pricesIncludeTaxes: row.prices_include_taxes,
    roundingPolicy: decodePolicy({ mode: row.rounding_mode, taxTiming: row.tax_timing }),
    globalDiscount,
    costComponents: decodeCostComponents(row.cost_components),
    lines,
  });
}
