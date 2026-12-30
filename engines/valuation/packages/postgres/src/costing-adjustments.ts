import type { CostAdjustmentRepository, CostStateFilter } from "@pazos-dev/valuation-core";

import { adjustmentFromRow } from "./costing-mappers.js";
import { encodeMinorUnits, type AdjustmentRow } from "./costing-rows.js";
import { lockCostPair, type PgTx } from "./pg-transaction.js";

const ADJUSTMENT_COLUMNS = `id, article_id, warehouse_id, target_entry_id, amount_minor_units,
  currency_code, currency_scale, reason, occurred_at, recorded_at`;

export function createAdjustmentsRepository(tx: PgTx): CostAdjustmentRepository {
  return {
    async insert(adjustment) {
      await lockCostPair(tx, adjustment.articleId.value, adjustment.warehouseId.value);
      await tx.client.query(
        `insert into valuation.cost_adjustments
           (company_id, id, article_id, warehouse_id, target_entry_id, amount_minor_units,
            currency_code, currency_scale, reason, occurred_at, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          tx.companyId,
          adjustment.id.value,
          adjustment.articleId.value,
          adjustment.warehouseId.value,
          adjustment.targetEntryId?.value ?? null,
          encodeMinorUnits(adjustment.amount.minorUnits),
          adjustment.amount.currency.code,
          adjustment.amount.currency.scale,
          adjustment.reason,
          adjustment.occurredAt.toISOString(),
          adjustment.recordedAt.toISOString(),
        ],
      );
    },
    async list(filter: CostStateFilter = {}) {
      const articleId = filter.articleId?.value ?? null;
      const warehouseId = filter.warehouseId?.value ?? null;
      const { rows } = await tx.client.query<AdjustmentRow>(
        `select ${ADJUSTMENT_COLUMNS}
           from valuation.cost_adjustments
          where company_id = $1
            and ($2::text is null or article_id = $2)
            and ($3::text is null or warehouse_id = $3)
          order by occurred_at asc, id collate "C" asc`,
        [tx.companyId, articleId, warehouseId],
      );
      return rows.map((row) => adjustmentFromRow(row));
    },
  };
}
