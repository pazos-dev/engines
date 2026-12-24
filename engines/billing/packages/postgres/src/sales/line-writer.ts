import type { QuoteLine, SaleLine } from "@pazos-dev/billing-core";

import { encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { encodeLine } from "./line-payload.js";

export async function writeQuoteLines(
  session: PgSession,
  companyId: string,
  quoteId: string,
  lines: readonly QuoteLine[],
): Promise<void> {
  for (let position = 0; position < lines.length; position += 1) {
    const line = lines[position];
    if (line === undefined) continue;
    await session.query(
      `insert into billing.quote_lines
         (company_id, quote_id, line_id, position, kind, quantity, line_data)
       values ($1, $2, $3, $4, $5, $6::numeric, $7::jsonb)`,
      [
        companyId,
        quoteId,
        line.lineId,
        position,
        line.kind,
        encodeDecimal(line.quantity),
        JSON.stringify(encodeLine(line)),
      ],
    );
  }
}

export async function writeSaleLines(
  session: PgSession,
  companyId: string,
  saleId: string,
  lines: readonly SaleLine[],
): Promise<void> {
  for (let position = 0; position < lines.length; position += 1) {
    const line = lines[position];
    if (line === undefined) continue;
    await session.query(
      `insert into billing.sale_lines
         (company_id, sale_id, line_id, position, kind, quantity, line_data)
       values ($1, $2, $3, $4, $5, $6::numeric, $7::jsonb)`,
      [
        companyId,
        saleId,
        line.lineId,
        position,
        line.kind,
        encodeDecimal(line.quantity),
        JSON.stringify(encodeLine(line)),
      ],
    );
  }
}
