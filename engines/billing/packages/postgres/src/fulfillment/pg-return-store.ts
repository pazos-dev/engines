import { Decimal } from "@pazos-dev/money";
import type {
  Return,
  ReturnDirection,
  ReturnFilter,
  ReturnInsertion,
  ReturnReader,
  ReturnWriter,
  ReturnedLineQuantity,
} from "@pazos-dev/billing-core";

import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeSaleStatus } from "../sales/document-codec.js";
import { decodePurchaseStatus } from "../purchases/purchase-codec.js";
import { encodeLots, encodeUnitIds } from "./delivery-codec.js";
import { mapReturn, mapReturnLines, type ReturnLineRow, type ReturnRow } from "./return-codec.js";

interface TotalRow {
  readonly source_line_id: string;
  readonly returned_quantity: string;
}

const ZERO = Decimal.fromDecimal("0");

const RETURN_COLUMNS = `id, direction, sale_id, purchase_id, reason, actor_id, occurred_at`;

/** Repositorio Postgres de devoluciones con bloqueo de origen y acumulados por linea. */
export class PgReturnStore implements ReturnReader, ReturnWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: string): Promise<Return | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<ReturnRow>(
      `select ${RETURN_COLUMNS} from billing.returns where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapReturn(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: ReturnFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly Return[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${String(values.length)}`);
    }
    if (filter.direction !== undefined) {
      values.push(filter.direction);
      conditions.push(`direction = $${String(values.length)}`);
    }
    if (filter.saleId !== undefined) {
      values.push(filter.saleId);
      conditions.push(`sale_id = $${String(values.length)}`);
    }
    if (filter.purchaseId !== undefined) {
      values.push(filter.purchaseId);
      conditions.push(`purchase_id = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<ReturnRow>(
      `select ${RETURN_COLUMNS} from billing.returns
       ${where}
       order by id asc
       limit $${String(values.length)}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapReturn(row, lines.get(row.id) ?? []));
  }

  async returnedQuantities(
    direction: ReturnDirection,
    sourceId: string,
  ): Promise<readonly ReturnedLineQuantity[]> {
    this.#session.requireScope();
    const table =
      direction === "customer"
        ? "billing.sale_line_return_totals"
        : "billing.purchase_line_return_totals";
    const lineColumn = direction === "customer" ? "sale_line_id" : "purchase_line_id";
    const sourceColumn = direction === "customer" ? "sale_id" : "purchase_id";
    const { rows } = await this.#session.query<TotalRow>(
      `select ${lineColumn} as source_line_id, returned_quantity::text as returned_quantity
         from ${table}
        where ${sourceColumn} = $1
        order by ${lineColumn} asc`,
      [sourceId],
    );
    return rows.map((row) => ({
      sourceLineId: row.source_line_id,
      quantity: decodeDecimal(row.returned_quantity),
    }));
  }

  async insert(entry: Return): Promise<ReturnInsertion> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;
    const sourceId = entry.sourceId();
    const customer = entry.direction === "customer";
    if (customer) {
      const locked = await this.#session.query<{ readonly status: string }>(
        `select status from billing.sales
          where company_id = $1 and id = $2
          for update`,
        [companyId, sourceId],
      );
      const row = locked.rows[0];
      if (row === undefined) return { status: "saleNotFound" };
      if (row.status !== "confirmed") {
        return { status: "saleNotConfirmed", saleStatus: decodeSaleStatus(row.status) };
      }
    } else {
      const locked = await this.#session.query<{ readonly status: string }>(
        `select status from billing.purchases
          where company_id = $1 and id = $2
          for update`,
        [companyId, sourceId],
      );
      const row = locked.rows[0];
      if (row === undefined) return { status: "purchaseNotFound" };
      if (row.status !== "confirmed") {
        return {
          status: "purchaseNotConfirmed",
          purchaseStatus: decodePurchaseStatus(row.status),
        };
      }
    }
    const existing = await this.#loadReturn(companyId, entry.id);
    if (existing !== null) return { status: "idTaken", return: existing };

    const orderedLines = [...entry.lines].toSorted((left, right) =>
      left.sourceLineId < right.sourceLineId ? -1 : left.sourceLineId > right.sourceLineId ? 1 : 0,
    );
    for (const line of orderedLines) {
      const sourceLine = customer
        ? await this.#session.query<{ readonly line_id: string }>(
            `select line_id from billing.sale_lines
              where company_id = $1 and sale_id = $2 and line_id = $3`,
            [companyId, sourceId, line.sourceLineId],
          )
        : await this.#session.query<{ readonly line_id: string }>(
            `select line_id from billing.purchase_lines
              where company_id = $1 and purchase_id = $2 and line_id = $3`,
            [companyId, sourceId, line.sourceLineId],
          );
      if (sourceLine.rows[0] === undefined) {
        return { status: "sourceLineNotFound", sourceLineId: line.sourceLineId };
      }
    }
    const deliveredRows = customer
      ? await this.#session.query<TotalRow>(
          `select sale_line_id as source_line_id, delivered_quantity::text as returned_quantity
             from billing.sale_line_delivery_totals
            where company_id = $1 and sale_id = $2`,
          [companyId, sourceId],
        )
      : await this.#session.query<TotalRow>(
          `select purchase_line_id as source_line_id, received_quantity::text as returned_quantity
             from billing.purchase_line_receipt_totals
            where company_id = $1 and purchase_id = $2`,
          [companyId, sourceId],
        );
    const delivered = new Map(
      deliveredRows.rows.map((row) => [row.source_line_id, decodeDecimal(row.returned_quantity)]),
    );
    const totalsTable = customer
      ? "billing.sale_line_return_totals"
      : "billing.purchase_line_return_totals";
    const sourceColumn = customer ? "sale_id" : "purchase_id";
    const lineColumn = customer ? "sale_line_id" : "purchase_line_id";
    for (const line of orderedLines) {
      await this.#session.query(
        `insert into ${totalsTable} (company_id, ${sourceColumn}, ${lineColumn}, returned_quantity)
         values ($1, $2, $3, 0)
         on conflict (company_id, ${sourceColumn}, ${lineColumn}) do nothing`,
        [companyId, sourceId, line.sourceLineId],
      );
    }
    const lockedTotals = await this.#session.query<TotalRow>(
      `select ${lineColumn} as source_line_id, returned_quantity::text as returned_quantity
         from ${totalsTable}
        where company_id = $1 and ${sourceColumn} = $2
          and ${lineColumn} = any($3::text[])
        order by ${lineColumn} asc
        for update`,
      [companyId, sourceId, orderedLines.map((line) => line.sourceLineId)],
    );
    const returned = new Map(
      lockedTotals.rows.map((row) => [row.source_line_id, decodeDecimal(row.returned_quantity)]),
    );
    for (const line of orderedLines) {
      const base = delivered.get(line.sourceLineId) ?? ZERO;
      const already = returned.get(line.sourceLineId) ?? ZERO;
      const remaining = base.subtract(already);
      if (line.quantity.compare(remaining) > 0) {
        return {
          status: "overReturn",
          sourceLineId: line.sourceLineId,
          remaining,
          requested: line.quantity,
        };
      }
    }
    try {
      await this.#session.query(
        `insert into billing.returns
           (company_id, id, direction, sale_id, purchase_id, reason, actor_id, occurred_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          companyId,
          entry.id,
          entry.direction,
          entry.saleId,
          entry.purchaseId,
          entry.reason,
          entry.actorId,
          entry.occurredAt,
        ],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.#loadReturn(companyId, entry.id);
        if (raced !== null) return { status: "idTaken", return: raced };
      }
      throw error;
    }
    for (let position = 0; position < entry.lines.length; position += 1) {
      const line = entry.lines[position];
      if (line === undefined) continue;
      await this.#session.query(
        `insert into billing.return_lines
           (company_id, return_id, direction, sale_id, purchase_id, source_line_id, position,
            quantity, warehouse_id, lots, destination, unit_ids)
         values ($1, $2, $3, $4, $5, $6, $7, $8::numeric, $9, $10::jsonb, $11, $12::jsonb)`,
        [
          companyId,
          entry.id,
          entry.direction,
          entry.saleId,
          entry.purchaseId,
          line.sourceLineId,
          position,
          encodeDecimal(line.quantity),
          line.warehouseId,
          encodeLots(line.lots),
          line.destination,
          encodeUnitIds(line.unitIds),
        ],
      );
    }
    for (const line of orderedLines) {
      await this.#session.query(
        `insert into ${totalsTable} (company_id, ${sourceColumn}, ${lineColumn}, returned_quantity)
         values ($1, $2, $3, $4::numeric)
         on conflict (company_id, ${sourceColumn}, ${lineColumn}) do update
           set returned_quantity =
                 ${totalsTable}.returned_quantity + excluded.returned_quantity,
               updated_at = now()`,
        [companyId, sourceId, line.sourceLineId, encodeDecimal(line.quantity)],
      );
    }
    return { status: "inserted" };
  }

  async #loadReturn(companyId: string, id: string): Promise<Return | null> {
    const { rows } = await this.#session.query<ReturnRow>(
      `select ${RETURN_COLUMNS}
         from billing.returns
        where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapReturn(row, lines.get(row.id) ?? []);
  }

  async #loadLines(
    ids: readonly string[],
  ): Promise<Map<string, readonly Return["lines"][number][]>> {
    const { rows } = await this.#session.query<ReturnLineRow>(
      `select return_id, source_line_id, quantity::text as quantity, warehouse_id, lots,
              destination, unit_ids
         from billing.return_lines
        where return_id = any($1::text[])
        order by return_id asc, position asc`,
      [ids],
    );
    return mapReturnLines(rows);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "23505"
  );
}
