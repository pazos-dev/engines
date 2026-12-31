import type {
  CostEntryRepository,
  CostLedger,
  CostOfSaleInsertion,
  CostOfSaleRecord,
  CostOfSaleRecordRepository,
  SourceReference,
} from "@pazos-dev/valuation-core";

import { createAdjustmentsRepository } from "./costing-adjustments.js";
import { entryFromRow, saleFromRow } from "./costing-mappers.js";
import { createOutflowsRepository } from "./costing-outflows.js";
import { createTransfersRepository } from "./costing-transfers.js";
import {
  encodeMinorUnits,
  type ConsumptionRow,
  type CostEntryRow,
  type CostOfSaleRow,
} from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { lockCostPair, lockSource, type PgTx } from "./pg-transaction.js";

const ENTRY_COLUMNS = `id, article_id, warehouse_id, source_kind, source_reference_id, quantity,
  document_minor_units, document_currency_code, document_currency_scale,
  exchange_rate_from_code, exchange_rate_from_scale, exchange_rate_to_code,
  exchange_rate_to_scale, exchange_rate_factor, functional_minor_units,
  functional_currency_code, functional_currency_scale, unit_cost, occurred_at, recorded_at`;

const SALE_COLUMNS = `id, article_id, warehouse_id, source_kind, source_reference_id, quantity,
  cost_minor_units, currency_code, currency_scale, method, occurred_at, recorded_at`;

const CONSUMPTION_COLUMNS = `layer_id, quantity, cost_minor_units, currency_code, currency_scale,
  sequence`;

interface BatchConsumptionRow extends ConsumptionRow {
  readonly cost_of_sale_record_id: string;
}

interface LatestRow {
  readonly latest: Date | null;
}

async function selectEntryBySource(
  tx: PgTx,
  source: SourceReference,
): Promise<CostEntryRow | undefined> {
  const { rows } = await tx.client.query<CostEntryRow>(
    `select ${ENTRY_COLUMNS}
       from valuation.cost_entries
      where company_id = $1 and source_kind = $2 and source_reference_id = $3`,
    [tx.companyId, source.kind, source.referenceId],
  );
  return rows[0];
}

async function selectConsumptions(tx: PgTx, recordId: string): Promise<readonly ConsumptionRow[]> {
  const { rows } = await tx.client.query<ConsumptionRow>(
    `select ${CONSUMPTION_COLUMNS}
       from valuation.cost_of_sale_layer_consumptions
      where company_id = $1 and cost_of_sale_record_id = $2
      order by sequence asc`,
    [tx.companyId, recordId],
  );
  return rows;
}

async function selectSaleBySource(
  tx: PgTx,
  source: SourceReference,
): Promise<CostOfSaleRecord | null> {
  const { rows } = await tx.client.query<CostOfSaleRow>(
    `select ${SALE_COLUMNS}
       from valuation.cost_of_sale_records
      where company_id = $1 and source_kind = $2 and source_reference_id = $3`,
    [tx.companyId, source.kind, source.referenceId],
  );
  const row = rows[0];
  if (row === undefined) {
    return null;
  }
  const consumptions = await selectConsumptions(tx, row.id);
  return saleFromRow(row, consumptions);
}

function createEntriesRepository(tx: PgTx): CostEntryRepository {
  return {
    async insert(entry) {
      await lockCostPair(tx, entry.articleId.value, entry.warehouseId.value);
      await lockSource(tx, entry.source.kind, entry.source.referenceId);
      const rate = entry.exchangeRate === undefined ? null : entry.exchangeRate.toJSON();
      const inserted = await tx.client.query<{ id: string }>(
        `insert into valuation.cost_entries
           (company_id, id, article_id, warehouse_id, source_kind, source_reference_id,
            quantity, document_minor_units, document_currency_code, document_currency_scale,
            exchange_rate_from_code, exchange_rate_from_scale, exchange_rate_to_code,
            exchange_rate_to_scale, exchange_rate_factor, functional_minor_units,
            functional_currency_code, functional_currency_scale, unit_cost, occurred_at,
            recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
                 $18, $19, $20, $21)
         on conflict (company_id, source_kind, source_reference_id) do nothing
         returning id`,
        [
          tx.companyId,
          entry.id.value,
          entry.articleId.value,
          entry.warehouseId.value,
          entry.source.kind,
          entry.source.referenceId,
          entry.quantity.toDecimal(),
          encodeMinorUnits(entry.documentMoney.minorUnits),
          entry.documentMoney.currency.code,
          entry.documentMoney.currency.scale,
          rate === null ? null : rate.from.code,
          rate === null ? null : rate.from.scale,
          rate === null ? null : rate.to.code,
          rate === null ? null : rate.to.scale,
          rate === null ? null : rate.factor,
          encodeMinorUnits(entry.functionalMoney.minorUnits),
          entry.functionalMoney.currency.code,
          entry.functionalMoney.currency.scale,
          entry.unitCost.toDecimal(),
          entry.occurredAt.toISOString(),
          entry.recordedAt.toISOString(),
        ],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        return { status: "inserted" };
      }
      const existing = await selectEntryBySource(tx, entry.source);
      if (existing === undefined) {
        throw ValuationPostgresError.invalidRow(
          "cost entry row disappeared after a source conflict",
        );
      }
      return { status: "alreadyRecorded", entry: entryFromRow(existing) };
    },
    async findBySource(source) {
      await lockSource(tx, source.kind, source.referenceId);
      const row = await selectEntryBySource(tx, source);
      return row === undefined ? null : entryFromRow(row);
    },
  };
}

function createCostOfSaleRepository(tx: PgTx): CostOfSaleRecordRepository {
  return {
    async insert(record): Promise<CostOfSaleInsertion> {
      await lockCostPair(tx, record.articleId.value, record.warehouseId.value);
      await lockSource(tx, record.source.kind, record.source.referenceId);
      const inserted = await tx.client.query<{ id: string }>(
        `insert into valuation.cost_of_sale_records
           (company_id, id, article_id, warehouse_id, source_kind, source_reference_id,
            quantity, cost_minor_units, currency_code, currency_scale, method, occurred_at,
            recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         on conflict (company_id, source_kind, source_reference_id) do nothing
         returning id`,
        [
          tx.companyId,
          record.id.value,
          record.articleId.value,
          record.warehouseId.value,
          record.source.kind,
          record.source.referenceId,
          record.quantity.toDecimal(),
          encodeMinorUnits(record.cost.minorUnits),
          record.cost.currency.code,
          record.cost.currency.scale,
          record.method,
          record.occurredAt.toISOString(),
          record.recordedAt.toISOString(),
        ],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        for (const [sequence, layer] of record.consumedLayers.entries()) {
          await tx.client.query(
            `insert into valuation.cost_of_sale_layer_consumptions
               (company_id, cost_of_sale_record_id, sequence, layer_id, quantity,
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
      const existing = await selectSaleBySource(tx, record.source);
      if (existing === null) {
        throw ValuationPostgresError.invalidRow(
          "cost of sale row disappeared after a source conflict",
        );
      }
      return { status: "alreadyRecorded", record: existing };
    },
    async findBySource(source) {
      await lockSource(tx, source.kind, source.referenceId);
      return selectSaleBySource(tx, source);
    },
    async listByPeriod(from, to) {
      const { rows: records } = await tx.client.query<CostOfSaleRow>(
        `select ${SALE_COLUMNS}
           from valuation.cost_of_sale_records
          where company_id = $1 and occurred_at >= $2 and occurred_at < $3
          order by occurred_at asc, id collate "C" asc`,
        [tx.companyId, from.toISOString(), to.toISOString()],
      );
      if (records.length === 0) {
        return [];
      }
      const ids = records.map((row) => row.id);
      const { rows: consumptions } = await tx.client.query<BatchConsumptionRow>(
        `select cost_of_sale_record_id, ${CONSUMPTION_COLUMNS}
           from valuation.cost_of_sale_layer_consumptions
          where company_id = $1 and cost_of_sale_record_id = any($2::text[])
          order by cost_of_sale_record_id collate "C" asc, sequence asc`,
        [tx.companyId, ids],
      );
      const byRecord = new Map<string, ConsumptionRow[]>();
      for (const consumption of consumptions) {
        const list = byRecord.get(consumption.cost_of_sale_record_id);
        if (list === undefined) {
          byRecord.set(consumption.cost_of_sale_record_id, [consumption]);
        } else {
          list.push(consumption);
        }
      }
      return records.map((row) => saleFromRow(row, byRecord.get(row.id) ?? []));
    },
  };
}

export function createCostLedger(tx: PgTx): CostLedger {
  return {
    entries: createEntriesRepository(tx),
    costOfSales: createCostOfSaleRepository(tx),
    outflows: createOutflowsRepository(tx),
    transfers: createTransfersRepository(tx),
    adjustments: createAdjustmentsRepository(tx),
    async lastMovementAt(articleId, warehouseId) {
      await lockCostPair(tx, articleId.value, warehouseId.value);
      const { rows } = await tx.client.query<LatestRow>(
        `select max(occurred_at) as latest
           from (
             select occurred_at from valuation.cost_entries
              where company_id = $1 and article_id = $2 and warehouse_id = $3
             union all
             select occurred_at from valuation.cost_of_sale_records
              where company_id = $1 and article_id = $2 and warehouse_id = $3
             union all
             select occurred_at from valuation.cost_outflow_records
              where company_id = $1 and article_id = $2 and warehouse_id = $3
             union all
             select occurred_at from valuation.cost_transfer_records
              where company_id = $1 and article_id = $2
                and (origin_warehouse_id = $3 or destination_warehouse_id = $3)
           ) movements`,
        [tx.companyId, articleId.value, warehouseId.value],
      );
      const latest = rows[0]?.latest;
      if (latest === null || latest === undefined) {
        return null;
      }
      return new Date(latest.getTime());
    },
  };
}
