import { Return, ReturnLine } from "@pazos-dev/billing-core";

import { BillingPostgresError } from "../errors.js";
import { decodeDecimal } from "../persistence/index.js";
import { decodeLots, decodeOccurredAt, decodeUnitIds } from "./delivery-codec.js";

export interface ReturnRow {
  readonly id: string;
  readonly direction: string;
  readonly sale_id: string | null;
  readonly purchase_id: string | null;
  readonly reason: string;
  readonly actor_id: string;
  readonly occurred_at: Date | string | null;
}

export interface ReturnLineRow {
  readonly return_id: string;
  readonly source_line_id: string;
  readonly quantity: string;
  readonly warehouse_id: string;
  readonly lots: unknown;
  readonly destination: string;
  readonly unit_ids: unknown;
}

export function mapReturnLines(
  rows: readonly ReturnLineRow[],
): Map<string, readonly Return["lines"][number][]> {
  const grouped = new Map<string, Return["lines"][number][]>();
  for (const row of rows) {
    const lots = decodeLots(row.lots);
    const unitIds = decodeUnitIds(row.unit_ids);
    const line = new ReturnLine({
      sourceLineId: row.source_line_id,
      quantity: decodeDecimal(row.quantity),
      warehouseId: row.warehouse_id,
      ...(lots === undefined ? {} : { lots }),
      destination: row.destination,
      ...(unitIds === undefined ? {} : { unitIds }),
    });
    const list = grouped.get(row.return_id);
    if (list === undefined) grouped.set(row.return_id, [line]);
    else list.push(line);
  }
  return grouped;
}

export function mapReturn(row: ReturnRow, lines: readonly ReturnLine[]): Return {
  if (lines.length === 0) {
    throw BillingPostgresError.invalidRow(`return ${row.id} has no lines`);
  }
  if (row.direction !== "customer" && row.direction !== "supplier") {
    throw BillingPostgresError.invalidStoredValue("returns.direction", "unsupported direction");
  }
  return new Return({
    id: row.id,
    direction: row.direction,
    saleId: row.sale_id,
    purchaseId: row.purchase_id,
    reason: row.reason,
    actorId: row.actor_id,
    occurredAt: decodeOccurredAt(row.occurred_at),
    lines,
  });
}
