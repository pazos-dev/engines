import type {
  CostAdjustmentRepository,
  CostStateFilter,
  SourceReference,
} from "@pazos-dev/valuation-core";

import { adjustmentFromRow } from "./costing-mappers.js";
import { encodeMinorUnits, type AdjustmentRow } from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { lockCostPair, lockSource, type PgTx } from "./pg-transaction.js";

const ADJUSTMENT_COLUMNS = `id, article_id, warehouse_id, source_kind, source_reference_id,
  target_entry_id, amount_minor_units, currency_code, currency_scale, reason, occurred_at,
  recorded_at`;

async function selectAdjustmentBySource(
  tx: PgTx,
  source: SourceReference,
): Promise<AdjustmentRow | undefined> {
  const { rows } = await tx.client.query<AdjustmentRow>(
    `select ${ADJUSTMENT_COLUMNS}
       from valuation.cost_adjustments
      where company_id = $1 and source_kind = $2 and source_reference_id = $3`,
    [tx.companyId, source.kind, source.referenceId],
  );
  return rows[0];
}

export function createAdjustmentsRepository(tx: PgTx): CostAdjustmentRepository {
  return {
    async insert(adjustment) {
      await lockCostPair(tx, adjustment.articleId.value, adjustment.warehouseId.value);
      await lockSource(tx, adjustment.source.kind, adjustment.source.referenceId);
      const inserted = await tx.client.query<{ id: string }>(
        `insert into valuation.cost_adjustments
           (company_id, id, article_id, warehouse_id, source_kind, source_reference_id,
            target_entry_id, amount_minor_units, currency_code, currency_scale, reason,
            occurred_at, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         on conflict (company_id, source_kind, source_reference_id) do nothing
         returning id`,
        [
          tx.companyId,
          adjustment.id.value,
          adjustment.articleId.value,
          adjustment.warehouseId.value,
          adjustment.source.kind,
          adjustment.source.referenceId,
          adjustment.targetEntryId?.value ?? null,
          encodeMinorUnits(adjustment.amount.minorUnits),
          adjustment.amount.currency.code,
          adjustment.amount.currency.scale,
          adjustment.reason,
          adjustment.occurredAt.toISOString(),
          adjustment.recordedAt.toISOString(),
        ],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        return { status: "inserted" };
      }
      const existing = await selectAdjustmentBySource(tx, adjustment.source);
      if (existing === undefined) {
        throw ValuationPostgresError.invalidRow(
          "cost adjustment row disappeared after a source conflict",
        );
      }
      return { status: "alreadyRecorded", adjustment: adjustmentFromRow(existing) };
    },
    async findBySource(source) {
      await lockSource(tx, source.kind, source.referenceId);
      const row = await selectAdjustmentBySource(tx, source);
      return row === undefined ? null : adjustmentFromRow(row);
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
