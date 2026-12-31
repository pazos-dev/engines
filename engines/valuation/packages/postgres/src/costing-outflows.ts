import type {
  CostOutflowFilter,
  CostOutflowInsertion,
  CostOutflowRecord,
  CostOutflowRepository,
  SourceReference,
} from "@pazos-dev/valuation-core";

import { outflowFromRow } from "./costing-mappers.js";
import { encodeMinorUnits, type ConsumptionRow, type CostOutflowRow } from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { lockCostPair, lockSource, type PgTx } from "./pg-transaction.js";

const OUTFLOW_COLUMNS = `id, purpose, article_id, warehouse_id, source_kind, source_reference_id,
  quantity, cost_minor_units, currency_code, currency_scale, method, target_entry_id, occurred_at,
  recorded_at`;

const CONSUMPTION_COLUMNS = `layer_id, quantity, cost_minor_units, currency_code, currency_scale,
  sequence`;

interface BatchOutflowConsumptionRow extends ConsumptionRow {
  readonly cost_outflow_record_id: string;
}

async function selectOutflowBySource(
  tx: PgTx,
  source: SourceReference,
): Promise<CostOutflowRow | undefined> {
  const { rows } = await tx.client.query<CostOutflowRow>(
    `select ${OUTFLOW_COLUMNS}
       from valuation.cost_outflow_records
      where company_id = $1 and source_kind = $2 and source_reference_id = $3`,
    [tx.companyId, source.kind, source.referenceId],
  );
  return rows[0];
}

async function selectOutflowConsumptions(
  tx: PgTx,
  recordId: string,
): Promise<readonly ConsumptionRow[]> {
  const { rows } = await tx.client.query<ConsumptionRow>(
    `select ${CONSUMPTION_COLUMNS}
       from valuation.cost_outflow_consumptions
      where company_id = $1 and cost_outflow_record_id = $2
      order by sequence asc`,
    [tx.companyId, recordId],
  );
  return rows;
}

async function selectOutflowBySourceWithConsumptions(
  tx: PgTx,
  source: SourceReference,
): Promise<CostOutflowRecord | null> {
  const row = await selectOutflowBySource(tx, source);
  if (row === undefined) {
    return null;
  }
  const consumptions = await selectOutflowConsumptions(tx, row.id);
  return outflowFromRow(row, consumptions);
}

export function createOutflowsRepository(tx: PgTx): CostOutflowRepository {
  return {
    async insert(record): Promise<CostOutflowInsertion> {
      await lockCostPair(tx, record.articleId.value, record.warehouseId.value);
      await lockSource(tx, record.source.kind, record.source.referenceId);
      const inserted = await tx.client.query<{ id: string }>(
        `insert into valuation.cost_outflow_records
           (company_id, id, purpose, article_id, warehouse_id, source_kind, source_reference_id,
            quantity, cost_minor_units, currency_code, currency_scale, method, target_entry_id,
            occurred_at, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         on conflict (company_id, source_kind, source_reference_id) do nothing
         returning id`,
        [
          tx.companyId,
          record.id.value,
          record.purpose,
          record.articleId.value,
          record.warehouseId.value,
          record.source.kind,
          record.source.referenceId,
          record.quantity.toDecimal(),
          encodeMinorUnits(record.cost.minorUnits),
          record.cost.currency.code,
          record.cost.currency.scale,
          record.method,
          record.targetEntryId?.value ?? null,
          record.occurredAt.toISOString(),
          record.recordedAt.toISOString(),
        ],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        for (const [sequence, layer] of record.consumedLayers.entries()) {
          await tx.client.query(
            `insert into valuation.cost_outflow_consumptions
               (company_id, cost_outflow_record_id, sequence, layer_id, quantity,
                cost_minor_units, currency_code, currency_scale)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              tx.companyId,
              record.id.value,
              sequence,
              layer.layerId.value,
              layer.quantity.toDecimal(),
              encodeMinorUnits(layer.cost.minorUnits),
              layer.cost.currency.code,
              layer.cost.currency.scale,
            ],
          );
        }
        return { status: "inserted" };
      }
      const existing = await selectOutflowBySourceWithConsumptions(tx, record.source);
      if (existing === null) {
        throw ValuationPostgresError.invalidRow(
          "cost outflow row disappeared after a source conflict",
        );
      }
      return { status: "alreadyRecorded", record: existing };
    },
    async findBySource(source) {
      await lockSource(tx, source.kind, source.referenceId);
      return selectOutflowBySourceWithConsumptions(tx, source);
    },
    async list(filter: CostOutflowFilter = {}) {
      const articleId = filter.articleId?.value ?? null;
      const warehouseId = filter.warehouseId?.value ?? null;
      const purpose = filter.purpose ?? null;
      const from = filter.from?.toISOString() ?? null;
      const to = filter.to?.toISOString() ?? null;
      const { rows: records } = await tx.client.query<CostOutflowRow>(
        `select ${OUTFLOW_COLUMNS}
           from valuation.cost_outflow_records
          where company_id = $1
            and ($2::text is null or article_id = $2)
            and ($3::text is null or warehouse_id = $3)
            and ($4::text is null or purpose = $4)
            and ($5::timestamptz is null or occurred_at >= $5)
            and ($6::timestamptz is null or occurred_at < $6)
          order by occurred_at asc, id collate "C" asc`,
        [tx.companyId, articleId, warehouseId, purpose, from, to],
      );
      if (records.length === 0) {
        return [];
      }
      const ids = records.map((row) => row.id);
      const { rows: consumptions } = await tx.client.query<BatchOutflowConsumptionRow>(
        `select cost_outflow_record_id, ${CONSUMPTION_COLUMNS}
           from valuation.cost_outflow_consumptions
          where company_id = $1 and cost_outflow_record_id = any($2::text[])
          order by cost_outflow_record_id collate "C" asc, sequence asc`,
        [tx.companyId, ids],
      );
      const byRecord = new Map<string, ConsumptionRow[]>();
      for (const consumption of consumptions) {
        const list = byRecord.get(consumption.cost_outflow_record_id);
        if (list === undefined) {
          byRecord.set(consumption.cost_outflow_record_id, [consumption]);
        } else {
          list.push(consumption);
        }
      }
      return records.map((row) => outflowFromRow(row, byRecord.get(row.id) ?? []));
    },
  };
}
