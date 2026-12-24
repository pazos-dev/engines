import { Decimal } from "@pazos-dev/money";
import {
  GoodsReceipt,
  GoodsReceiptLine,
  type GoodsReceiptFilter,
  type GoodsReceiptInsertion,
  type GoodsReceiptReader,
  type GoodsReceiptWriter,
  type ReceivedLineQuantity,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodePurchaseStatus } from "../purchases/purchase-codec.js";
import {
  decodeLots,
  decodeOccurredAt,
  decodeUnitIds,
  encodeLots,
  encodeUnitIds,
} from "./delivery-codec.js";

const ZERO = Decimal.fromDecimal("0");

interface GoodsReceiptRow {
  readonly id: string;
  readonly purchase_id: string;
  readonly invoice_id: string | null;
  readonly occurred_at: Date | string | null;
}

interface GoodsReceiptLineRow {
  readonly receipt_id: string;
  readonly purchase_line_id: string;
  readonly quantity: string;
  readonly warehouse_id: string;
  readonly lots: unknown;
  readonly unit_ids: unknown;
}

interface TotalRow {
  readonly purchase_line_id: string;
  readonly received_quantity: string;
}

/** Repositorio Postgres de recepciones con bloqueo de compra y acumulado por linea de compra. */
export class PgGoodsReceiptStore implements GoodsReceiptReader, GoodsReceiptWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: string): Promise<GoodsReceipt | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<GoodsReceiptRow>(
      `select id, purchase_id, invoice_id, occurred_at
         from billing.goods_receipts
        where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapReceipt(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: GoodsReceiptFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly GoodsReceipt[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${String(values.length)}`);
    }
    if (filter.purchaseId !== undefined) {
      values.push(filter.purchaseId);
      conditions.push(`purchase_id = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<GoodsReceiptRow>(
      `select id, purchase_id, invoice_id, occurred_at
         from billing.goods_receipts
       ${where}
       order by id asc
       limit $${String(values.length)}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapReceipt(row, lines.get(row.id) ?? []));
  }

  async receivedQuantities(purchaseId: string): Promise<readonly ReceivedLineQuantity[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<TotalRow>(
      `select purchase_line_id, received_quantity::text as received_quantity
         from billing.purchase_line_receipt_totals
        where purchase_id = $1
        order by purchase_line_id asc`,
      [purchaseId],
    );
    return rows.map((row) => ({
      purchaseLineId: row.purchase_line_id,
      quantity: decodeDecimal(row.received_quantity),
    }));
  }

  async insert(receipt: GoodsReceipt): Promise<GoodsReceiptInsertion> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;

    const purchaseLock = await this.#session.query<{ readonly status: string }>(
      `select status from billing.purchases
        where company_id = $1 and id = $2
        for update`,
      [companyId, receipt.purchaseId],
    );
    const purchaseRow = purchaseLock.rows[0];
    if (purchaseRow === undefined) return { status: "purchaseNotFound" };
    if (purchaseRow.status !== "confirmed") {
      return {
        status: "purchaseNotConfirmed",
        purchaseStatus: decodePurchaseStatus(purchaseRow.status),
      };
    }

    const existing = await this.#loadReceipt(companyId, receipt.id);
    if (existing !== null) return { status: "idTaken", receipt: existing };

    const orderedLines = [...receipt.lines].toSorted((left, right) =>
      left.purchaseLineId < right.purchaseLineId
        ? -1
        : left.purchaseLineId > right.purchaseLineId
          ? 1
          : 0,
    );
    const quantities = new Map<string, Decimal>();
    for (const line of orderedLines) {
      const { rows } = await this.#session.query<{ readonly quantity: string }>(
        `select quantity::text as quantity
           from billing.purchase_lines
          where company_id = $1 and purchase_id = $2 and line_id = $3`,
        [companyId, receipt.purchaseId, line.purchaseLineId],
      );
      const row = rows[0];
      if (row === undefined) {
        return { status: "purchaseLineNotFound", purchaseLineId: line.purchaseLineId };
      }
      quantities.set(line.purchaseLineId, decodeDecimal(row.quantity));
    }
    const totals = await this.#session.query<TotalRow>(
      `select purchase_line_id, received_quantity::text as received_quantity
         from billing.purchase_line_receipt_totals
        where company_id = $1 and purchase_id = $2
        order by purchase_line_id asc
        for update`,
      [companyId, receipt.purchaseId],
    );
    const received = new Map(
      totals.rows.map((row) => [row.purchase_line_id, decodeDecimal(row.received_quantity)]),
    );
    const previousReceived: ReceivedLineQuantity[] = [];
    for (const line of orderedLines) {
      const ordered = quantities.get(line.purchaseLineId) ?? ZERO;
      const previous = received.get(line.purchaseLineId) ?? ZERO;
      const remaining = ordered.subtract(previous);
      if (line.quantity.compare(remaining) > 0) {
        return {
          status: "overReceipt",
          purchaseLineId: line.purchaseLineId,
          remaining,
          requested: line.quantity,
        };
      }
      previousReceived.push({ purchaseLineId: line.purchaseLineId, quantity: previous });
    }

    try {
      await this.#session.query(
        `insert into billing.goods_receipts (company_id, id, purchase_id, invoice_id, occurred_at)
         values ($1, $2, $3, $4, $5)`,
        [companyId, receipt.id, receipt.purchaseId, receipt.invoiceId, receipt.occurredAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.#loadReceipt(companyId, receipt.id);
        if (raced !== null) return { status: "idTaken", receipt: raced };
      }
      throw error;
    }
    for (let position = 0; position < receipt.lines.length; position += 1) {
      const line = receipt.lines[position];
      if (line === undefined) continue;
      await this.#session.query(
        `insert into billing.goods_receipt_lines
           (company_id, receipt_id, purchase_id, purchase_line_id, position, quantity,
            warehouse_id, lots, unit_ids)
         values ($1, $2, $3, $4, $5, $6::numeric, $7, $8::jsonb, $9::jsonb)`,
        [
          companyId,
          receipt.id,
          receipt.purchaseId,
          line.purchaseLineId,
          position,
          encodeDecimal(line.quantity),
          line.warehouseId,
          encodeLots(line.lots),
          encodeUnitIds(line.unitIds),
        ],
      );
    }
    for (const line of orderedLines) {
      await this.#session.query(
        `insert into billing.purchase_line_receipt_totals
           (company_id, purchase_id, purchase_line_id, received_quantity)
         values ($1, $2, $3, $4::numeric)
         on conflict (company_id, purchase_id, purchase_line_id) do update
           set received_quantity =
                 billing.purchase_line_receipt_totals.received_quantity + excluded.received_quantity,
               updated_at = now()`,
        [companyId, receipt.purchaseId, line.purchaseLineId, encodeDecimal(line.quantity)],
      );
    }
    return { status: "inserted", previousReceived };
  }

  async #loadReceipt(companyId: string, id: string): Promise<GoodsReceipt | null> {
    const { rows } = await this.#session.query<GoodsReceiptRow>(
      `select id, purchase_id, invoice_id, occurred_at
         from billing.goods_receipts
        where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapReceipt(row, lines.get(row.id) ?? []);
  }

  async #loadLines(ids: readonly string[]): Promise<Map<string, GoodsReceiptLine[]>> {
    const { rows } = await this.#session.query<GoodsReceiptLineRow>(
      `select receipt_id, purchase_line_id, quantity::text as quantity, warehouse_id, lots,
              unit_ids
         from billing.goods_receipt_lines
        where receipt_id = any($1::text[])
        order by receipt_id asc, position asc`,
      [ids],
    );
    const grouped = new Map<string, GoodsReceiptLine[]>();
    for (const row of rows) {
      const lots = decodeLots(row.lots);
      const unitIds = decodeUnitIds(row.unit_ids);
      const line = new GoodsReceiptLine({
        purchaseLineId: row.purchase_line_id,
        quantity: decodeDecimal(row.quantity),
        warehouseId: row.warehouse_id,
        ...(lots === undefined ? {} : { lots }),
        ...(unitIds === undefined ? {} : { unitIds }),
      });
      const list = grouped.get(row.receipt_id);
      if (list === undefined) grouped.set(row.receipt_id, [line]);
      else list.push(line);
    }
    return grouped;
  }
}

function mapReceipt(row: GoodsReceiptRow, lines: readonly GoodsReceiptLine[]): GoodsReceipt {
  if (lines.length === 0) {
    throw BillingPostgresError.invalidRow(`goods receipt ${row.id} has no lines`);
  }
  return new GoodsReceipt({
    id: row.id,
    purchaseId: row.purchase_id,
    invoiceId: row.invoice_id,
    occurredAt: decodeOccurredAt(row.occurred_at),
    lines,
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "23505"
  );
}
