import { InvoiceLine } from "@pazos-dev/billing-core";
import type { Invoice, InvoiceLineSource } from "@pazos-dev/billing-core";

import { encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import {
  decodeInvoiceLineSnapshot,
  decodeInvoiceLineSource,
  encodeAllocation,
  encodeInvoiceLineSnapshot,
} from "./invoice-codec.js";

interface InvoiceLineRow {
  readonly invoice_id: string;
  readonly line_id: string;
  readonly line_data: unknown;
}

interface SourceRow {
  readonly invoice_id: string;
  readonly invoice_line_id: string;
  readonly source_type: string;
  readonly source_id: string;
  readonly source_line_id: string;
  readonly quantity: string;
  readonly allocation: unknown;
}

export async function writeInvoiceLines(
  session: PgSession,
  companyId: string,
  invoice: Invoice,
): Promise<void> {
  for (let position = 0; position < invoice.lines.length; position += 1) {
    const line = invoice.lines[position];
    if (line === undefined) continue;
    await session.query(
      `insert into billing.invoice_lines
         (company_id, invoice_id, line_id, position, kind, quantity, line_data)
       values ($1, $2, $3, $4, $5, $6::numeric, $7::jsonb)`,
      [
        companyId,
        invoice.id,
        line.lineId,
        position,
        line.snapshot.kind,
        encodeDecimal(line.quantity),
        JSON.stringify(encodeInvoiceLineSnapshot(line.snapshot)),
      ],
    );
    for (const source of line.sources) {
      await session.query(
        `insert into billing.invoice_line_sources
           (company_id, invoice_id, invoice_line_id, source_type, source_id, source_line_id,
            quantity, allocation)
         values ($1, $2, $3, $4, $5, $6, $7::numeric, $8::jsonb)`,
        [
          companyId,
          invoice.id,
          line.lineId,
          source.sourceType,
          source.sourceId,
          source.sourceLineId,
          encodeDecimal(source.quantity),
          JSON.stringify(encodeAllocation(source)),
        ],
      );
    }
  }
}

export async function loadInvoiceLines(
  session: PgSession,
  invoiceIds: readonly string[],
): Promise<Map<string, readonly InvoiceLine[]>> {
  const { rows: lineRows } = await session.query<InvoiceLineRow>(
    `select invoice_id, line_id, line_data
       from billing.invoice_lines
      where invoice_id = any($1::text[])
      order by invoice_id asc, position asc`,
    [invoiceIds],
  );
  const sourceRows =
    lineRows.length === 0
      ? []
      : (
          await session.query<SourceRow>(
            `select invoice_id, invoice_line_id, source_type, source_id, source_line_id,
                    quantity::text as quantity, allocation
               from billing.invoice_line_sources
              where invoice_id = any($1::text[])
              order by invoice_id asc, invoice_line_id asc, source_type asc,
                       source_id asc, source_line_id asc`,
            [invoiceIds],
          )
        ).rows;
  const sourcesByLine = new Map<string, InvoiceLineSource[]>();
  for (const row of sourceRows) {
    const key = lineKey(row.invoice_id, row.invoice_line_id);
    const list = sourcesByLine.get(key) ?? [];
    list.push(decodeInvoiceLineSource(row));
    sourcesByLine.set(key, list);
  }
  const grouped = new Map<string, InvoiceLine[]>();
  for (const row of lineRows) {
    const sources = sourcesByLine.get(lineKey(row.invoice_id, row.line_id)) ?? [];
    const line = new InvoiceLine({
      lineId: row.line_id,
      snapshot: decodeInvoiceLineSnapshot(row.line_data),
      sources,
    });
    const list = grouped.get(row.invoice_id) ?? [];
    list.push(line);
    grouped.set(row.invoice_id, list);
  }
  return grouped;
}

function lineKey(invoiceId: string, lineId: string): string {
  return `${invoiceId}\u0000${lineId}`;
}
