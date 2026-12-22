import { Decimal } from "@pazos-dev/money";
import {
  Delivery,
  DeliveryLine,
  type DeliveryLineKind,
  type DeliveredLineQuantity,
  type DeliveryFilter,
  type DeliveryInsertion,
  type DeliveryReader,
  type DeliveryWriter,
} from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal, encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { decodeSaleStatus } from "../sales/document-codec.js";
import {
  decodeLots,
  decodeOccurredAt,
  decodeUnitIds,
  encodeLots,
  encodeUnitIds,
} from "./delivery-codec.js";

const ZERO = Decimal.fromDecimal("0");

interface DeliveryRow {
  readonly id: string;
  readonly sale_id: string;
  readonly occurred_at: Date | string | null;
}

interface DeliveryLineRow {
  readonly delivery_id: string;
  readonly sale_line_id: string;
  readonly quantity: string;
  readonly kind: string;
  readonly warehouse_id: string | null;
  readonly lots: unknown;
  readonly unit_ids: unknown;
}

interface TotalRow {
  readonly sale_line_id: string;
  readonly delivered_quantity: string;
}

/** Repositorio Postgres de entregas con bloqueo de venta y acumulado por linea de venta. */
export class PgDeliveryStore implements DeliveryReader, DeliveryWriter {
  readonly #session: PgSession;

  constructor(session: PgSession) {
    this.#session = session;
  }

  async findById(id: string): Promise<Delivery | null> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<DeliveryRow>(
      `select id, sale_id, occurred_at from billing.deliveries where id = $1`,
      [id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapDelivery(row, lines.get(row.id) ?? []);
  }

  async list(
    filter: DeliveryFilter,
    after: string | null,
    limit: number,
  ): Promise<readonly Delivery[]> {
    this.#session.requireScope();
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (after !== null) {
      values.push(after);
      conditions.push(`id > $${String(values.length)}`);
    }
    if (filter.saleId !== undefined) {
      values.push(filter.saleId);
      conditions.push(`sale_id = $${String(values.length)}`);
    }
    values.push(limit);
    const where = conditions.length === 0 ? "" : `where ${conditions.join(" and ")}`;
    const { rows } = await this.#session.query<DeliveryRow>(
      `select id, sale_id, occurred_at from billing.deliveries
       ${where}
       order by id asc
       limit $${String(values.length)}`,
      values,
    );
    if (rows.length === 0) return [];
    const lines = await this.#loadLines(rows.map((row) => row.id));
    return rows.map((row) => mapDelivery(row, lines.get(row.id) ?? []));
  }

  async deliveredQuantities(saleId: string): Promise<readonly DeliveredLineQuantity[]> {
    this.#session.requireScope();
    const { rows } = await this.#session.query<TotalRow>(
      `select sale_line_id, delivered_quantity::text as delivered_quantity
         from billing.sale_line_delivery_totals
        where sale_id = $1
        order by sale_line_id asc`,
      [saleId],
    );
    return rows.map((row) => ({
      saleLineId: row.sale_line_id,
      quantity: decodeDecimal(row.delivered_quantity),
    }));
  }

  async insert(delivery: Delivery): Promise<DeliveryInsertion> {
    const scope = this.#session.requireScope();
    const companyId = scope.companyId;

    const saleLock = await this.#session.query<{ readonly status: string }>(
      `select status from billing.sales
        where company_id = $1 and id = $2
        for update`,
      [companyId, delivery.saleId],
    );
    const saleRow = saleLock.rows[0];
    if (saleRow === undefined) return { status: "saleNotFound" };
    if (saleRow.status !== "confirmed") {
      return { status: "saleNotConfirmed", saleStatus: decodeSaleStatus(saleRow.status) };
    }

    const existing = await this.#loadDelivery(companyId, delivery.id);
    if (existing !== null) return { status: "idTaken", delivery: existing };

    const orderedLines = [...delivery.lines].toSorted((left, right) =>
      left.saleLineId < right.saleLineId ? -1 : left.saleLineId > right.saleLineId ? 1 : 0,
    );
    const quantities = new Map<string, Decimal>();
    for (const line of orderedLines) {
      const { rows } = await this.#session.query<{ readonly quantity: string }>(
        `select quantity::text as quantity
           from billing.sale_lines
          where company_id = $1 and sale_id = $2 and line_id = $3`,
        [companyId, delivery.saleId, line.saleLineId],
      );
      const row = rows[0];
      if (row === undefined) {
        return { status: "saleLineNotFound", saleLineId: line.saleLineId };
      }
      quantities.set(line.saleLineId, decodeDecimal(row.quantity));
    }
    const totals = await this.#session.query<TotalRow>(
      `select sale_line_id, delivered_quantity::text as delivered_quantity
         from billing.sale_line_delivery_totals
        where company_id = $1 and sale_id = $2
        order by sale_line_id asc
        for update`,
      [companyId, delivery.saleId],
    );
    const delivered = new Map(
      totals.rows.map((row) => [row.sale_line_id, decodeDecimal(row.delivered_quantity)]),
    );
    for (const line of orderedLines) {
      const ordered = quantities.get(line.saleLineId) ?? ZERO;
      const remaining = ordered.subtract(delivered.get(line.saleLineId) ?? ZERO);
      if (line.quantity.compare(remaining) > 0) {
        return {
          status: "overDelivery",
          saleLineId: line.saleLineId,
          remaining,
          requested: line.quantity,
        };
      }
    }

    try {
      await this.#session.query(
        `insert into billing.deliveries (company_id, id, sale_id, occurred_at)
         values ($1, $2, $3, $4)`,
        [companyId, delivery.id, delivery.saleId, delivery.occurredAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.#loadDelivery(companyId, delivery.id);
        if (raced !== null) return { status: "idTaken", delivery: raced };
      }
      throw error;
    }
    for (let position = 0; position < delivery.lines.length; position += 1) {
      const line = delivery.lines[position];
      if (line === undefined) continue;
      if (line.kind === null) {
        throw new Error("invariant: delivery line kind is missing");
      }
      await this.#session.query(
        `insert into billing.delivery_lines
           (company_id, delivery_id, sale_id, sale_line_id, position, quantity,
            warehouse_id, lots, line_kind, unit_ids)
         values ($1, $2, $3, $4, $5, $6::numeric, $7, $8::jsonb, $9, $10::jsonb)`,
        [
          companyId,
          delivery.id,
          delivery.saleId,
          line.saleLineId,
          position,
          encodeDecimal(line.quantity),
          line.warehouseId,
          encodeLots(line.lots),
          line.kind,
          encodeUnitIds(line.unitIds),
        ],
      );
    }
    for (const line of orderedLines) {
      await this.#session.query(
        `insert into billing.sale_line_delivery_totals
           (company_id, sale_id, sale_line_id, delivered_quantity)
         values ($1, $2, $3, $4::numeric)
         on conflict (company_id, sale_id, sale_line_id) do update
           set delivered_quantity =
                 billing.sale_line_delivery_totals.delivered_quantity + excluded.delivered_quantity,
               updated_at = now()`,
        [companyId, delivery.saleId, line.saleLineId, encodeDecimal(line.quantity)],
      );
    }
    return { status: "inserted" };
  }

  async #loadDelivery(companyId: string, id: string): Promise<Delivery | null> {
    const { rows } = await this.#session.query<DeliveryRow>(
      `select id, sale_id, occurred_at
         from billing.deliveries
        where company_id = $1 and id = $2`,
      [companyId, id],
    );
    const row = rows[0];
    if (row === undefined) return null;
    const lines = await this.#loadLines([row.id]);
    return mapDelivery(row, lines.get(row.id) ?? []);
  }

  async #loadLines(ids: readonly string[]): Promise<Map<string, DeliveryLine[]>> {
    const { rows } = await this.#session.query<DeliveryLineRow>(
      `select delivery_id, sale_line_id, quantity::text as quantity, line_kind as kind,
              warehouse_id, lots, unit_ids
         from billing.delivery_lines
        where delivery_id = any($1::text[])
        order by delivery_id asc, position asc`,
      [ids],
    );
    const grouped = new Map<string, DeliveryLine[]>();
    for (const row of rows) {
      const lots = decodeLots(row.lots);
      const unitIds = decodeUnitIds(row.unit_ids);
      const line = new DeliveryLine({
        saleLineId: row.sale_line_id,
        quantity: decodeDecimal(row.quantity),
        kind: decodeKind(row.kind),
        ...(row.warehouse_id === null ? {} : { warehouseId: row.warehouse_id }),
        ...(lots === undefined ? {} : { lots }),
        ...(unitIds === undefined ? {} : { unitIds }),
      });
      const list = grouped.get(row.delivery_id);
      if (list === undefined) grouped.set(row.delivery_id, [line]);
      else list.push(line);
    }
    return grouped;
  }
}

function mapDelivery(row: DeliveryRow, lines: readonly DeliveryLine[]): Delivery {
  if (lines.length === 0) {
    throw BillingPostgresError.invalidRow(`delivery ${row.id} has no lines`);
  }
  return new Delivery({
    id: row.id,
    saleId: row.sale_id,
    occurredAt: decodeOccurredAt(row.occurred_at),
    lines,
  });
}

function decodeKind(value: string): DeliveryLineKind {
  if (value !== "product" && value !== "service" && value !== "manual-service") {
    throw BillingPostgresError.invalidStoredValue("delivery_lines.line_kind", "unsupported kind");
  }
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "23505"
  );
}
