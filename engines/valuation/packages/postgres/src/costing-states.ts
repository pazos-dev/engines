import { ArticleId, WarehouseId } from "@pazos-dev/valuation-core";
import type { CostState, CostStateRepository } from "@pazos-dev/valuation-core";

import {
  fifoStateFromRows,
  isFifoCostState,
  isWeightedAverageState,
  weightedStateFromRow,
} from "./costing-mappers.js";
import { encodeMinorUnits, type CostLayerRow, type WeightedStateRow } from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { lockCostPair, type PgTx } from "./pg-transaction.js";

const LAYER_COLUMNS = `id, entry_id, article_id, warehouse_id, source_kind, source_reference_id,
  quantity, remaining_quantity, remaining_cost_minor_units, currency_code, currency_scale,
  sequence, occurred_at, recorded_at`;

const WEIGHTED_COLUMNS = `article_id, warehouse_id, quantity, total_cost_minor_units,
  currency_code, currency_scale`;

interface LayerGroup {
  readonly articleId: ArticleId;
  readonly warehouseId: WarehouseId;
  readonly rows: CostLayerRow[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createCostStateRepository(tx: PgTx): CostStateRepository {
  async function deleteLayers(articleId: string, warehouseId: string): Promise<void> {
    await tx.client.query(
      `delete from valuation.cost_layers
        where company_id = $1 and article_id = $2 and warehouse_id = $3`,
      [tx.companyId, articleId, warehouseId],
    );
  }

  async function deleteWeightedState(articleId: string, warehouseId: string): Promise<void> {
    await tx.client.query(
      `delete from valuation.weighted_average_states
        where company_id = $1 and article_id = $2 and warehouse_id = $3`,
      [tx.companyId, articleId, warehouseId],
    );
  }

  return {
    async find(articleId, warehouseId) {
      await lockCostPair(tx, articleId.value, warehouseId.value);
      const weighted = await tx.client.query<WeightedStateRow>(
        `select ${WEIGHTED_COLUMNS}
           from valuation.weighted_average_states
          where company_id = $1 and article_id = $2 and warehouse_id = $3`,
        [tx.companyId, articleId.value, warehouseId.value],
      );
      const weightedRow = weighted.rows[0];
      if (weightedRow !== undefined) {
        return weightedStateFromRow(weightedRow);
      }

      const layers = await tx.client.query<CostLayerRow>(
        `select ${LAYER_COLUMNS}
           from valuation.cost_layers
          where company_id = $1 and article_id = $2 and warehouse_id = $3
          order by sequence asc, id collate "C" asc`,
        [tx.companyId, articleId.value, warehouseId.value],
      );
      if (layers.rows.length === 0) {
        return null;
      }
      return fifoStateFromRows(articleId, warehouseId, layers.rows);
    },

    async save(state) {
      await lockCostPair(tx, state.articleId.value, state.warehouseId.value);

      if (isWeightedAverageState(state)) {
        await deleteLayers(state.articleId.value, state.warehouseId.value);
        await tx.client.query(
          `insert into valuation.weighted_average_states
             (company_id, article_id, warehouse_id, quantity, total_cost_minor_units,
              currency_code, currency_scale)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (company_id, article_id, warehouse_id) do update
             set quantity = excluded.quantity,
                 total_cost_minor_units = excluded.total_cost_minor_units,
                 currency_code = excluded.currency_code,
                 currency_scale = excluded.currency_scale`,
          [
            tx.companyId,
            state.articleId.value,
            state.warehouseId.value,
            state.quantity.toDecimal(),
            encodeMinorUnits(state.totalCost.minorUnits),
            state.totalCost.currency.code,
            state.totalCost.currency.scale,
          ],
        );
        return;
      }

      if (!isFifoCostState(state)) {
        throw ValuationPostgresError.invalidRow("unsupported cost state instance");
      }

      await deleteWeightedState(state.articleId.value, state.warehouseId.value);
      await deleteLayers(state.articleId.value, state.warehouseId.value);
      for (const layer of state.layers) {
        await tx.client.query(
          `insert into valuation.cost_layers
             (company_id, id, entry_id, article_id, warehouse_id, source_kind,
              source_reference_id, quantity, remaining_quantity, remaining_cost_minor_units,
              currency_code, currency_scale, sequence, occurred_at, recorded_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            tx.companyId,
            layer.id.value,
            layer.entryId.value,
            layer.articleId.value,
            layer.warehouseId.value,
            layer.source.kind,
            layer.source.referenceId,
            layer.quantity.toDecimal(),
            layer.remainingQuantity.toDecimal(),
            encodeMinorUnits(layer.remainingCost.minorUnits),
            layer.remainingCost.currency.code,
            layer.remainingCost.currency.scale,
            layer.sequence,
            layer.occurredAt.toISOString(),
            layer.recordedAt.toISOString(),
          ],
        );
      }
    },

    async list(filter = {}) {
      const articleId = filter.articleId?.value ?? null;
      const warehouseId = filter.warehouseId?.value ?? null;

      const weighted = await tx.client.query<WeightedStateRow>(
        `select ${WEIGHTED_COLUMNS}
           from valuation.weighted_average_states
          where company_id = $1
            and ($2::text is null or article_id = $2)
            and ($3::text is null or warehouse_id = $3)`,
        [tx.companyId, articleId, warehouseId],
      );
      const layers = await tx.client.query<CostLayerRow>(
        `select ${LAYER_COLUMNS}
           from valuation.cost_layers
          where company_id = $1
            and ($2::text is null or article_id = $2)
            and ($3::text is null or warehouse_id = $3)
          order by article_id collate "C" asc, warehouse_id collate "C" asc,
                   sequence asc, id collate "C" asc`,
        [tx.companyId, articleId, warehouseId],
      );

      const states: CostState[] = weighted.rows.map((row) => weightedStateFromRow(row));
      const groups = new Map<string, LayerGroup>();
      for (const row of layers.rows) {
        const key = JSON.stringify([row.article_id, row.warehouse_id]);
        const existing = groups.get(key);
        if (existing === undefined) {
          groups.set(key, {
            articleId: ArticleId.from(row.article_id),
            warehouseId: WarehouseId.from(row.warehouse_id),
            rows: [row],
          });
        } else {
          existing.rows.push(row);
        }
      }
      for (const group of groups.values()) {
        states.push(fifoStateFromRows(group.articleId, group.warehouseId, group.rows));
      }
      states.sort(
        (left, right) =>
          compareText(left.articleId.value, right.articleId.value) ||
          compareText(left.warehouseId.value, right.warehouseId.value),
      );
      return states;
    },
  };
}
