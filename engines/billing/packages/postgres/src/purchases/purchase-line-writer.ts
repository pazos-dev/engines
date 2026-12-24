import type { PurchaseLine } from "@pazos-dev/billing-core";

import { encodeDecimal } from "../persistence/index.js";
import type { PgSession } from "../pg/index.js";
import { encodePurchaseLine } from "./purchase-codec.js";

export async function writePurchaseLines(
  session: PgSession,
  companyId: string,
  purchaseId: string,
  lines: readonly PurchaseLine[],
): Promise<void> {
  for (let position = 0; position < lines.length; position += 1) {
    const line = lines[position];
    if (line === undefined) continue;
    await session.query(
      `insert into billing.purchase_lines
         (company_id, purchase_id, line_id, position, kind, quantity, line_data)
       values ($1, $2, $3, $4, $5, $6::numeric, $7::jsonb)`,
      [
        companyId,
        purchaseId,
        line.lineId,
        position,
        line.kind,
        encodeDecimal(line.quantity),
        JSON.stringify(encodePurchaseLine(line)),
      ],
    );
  }
}
