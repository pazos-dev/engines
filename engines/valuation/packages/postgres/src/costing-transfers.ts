import type {
  CostTransferFilter,
  CostTransferInsertion,
  CostTransferRecord,
  CostTransferRepository,
  SourceReference,
} from "@pazos-dev/valuation-core";

import { transferFromRow } from "./costing-mappers.js";
import { encodeMinorUnits, type ConsumptionRow, type CostTransferRow } from "./costing-rows.js";
import { ValuationPostgresError } from "./errors.js";
import { lockCostPair, lockSource, type PgTx } from "./pg-transaction.js";

const TRANSFER_COLUMNS = `id, article_id, origin_warehouse_id, destination_warehouse_id,
  source_kind, source_reference_id, quantity, cost_minor_units, currency_code, currency_scale,
  origin_method, destination_method, occurred_at, recorded_at`;

const CONSUMPTION_COLUMNS = `layer_id, quantity, cost_minor_units, currency_code, currency_scale,
  sequence`;

interface BatchTransferConsumptionRow extends ConsumptionRow {
  readonly cost_transfer_record_id: string;
}

async function selectTransferBySource(
  tx: PgTx,
  source: SourceReference,
): Promise<CostTransferRow | undefined> {
  const { rows } = await tx.client.query<CostTransferRow>(
    `select ${TRANSFER_COLUMNS}
       from valuation.cost_transfer_records
      where company_id = $1 and source_kind = $2 and source_reference_id = $3`,
    [tx.companyId, source.kind, source.referenceId],
  );
  return rows[0];
}

async function selectTransferConsumptions(
  tx: PgTx,
  recordId: string,
): Promise<readonly ConsumptionRow[]> {
  const { rows } = await tx.client.query<ConsumptionRow>(
    `select ${CONSUMPTION_COLUMNS}
       from valuation.cost_transfer_consumptions
      where company_id = $1 and cost_transfer_record_id = $2
      order by sequence asc`,
    [tx.companyId, recordId],
  );
  return rows;
}

async function selectTransferBySourceWithConsumptions(
  tx: PgTx,
  source: SourceReference,
): Promise<CostTransferRecord | null> {
  const row = await selectTransferBySource(tx, source);
  if (row === undefined) {
    return null;
  }
  const consumptions = await selectTransferConsumptions(tx, row.id);
  return transferFromRow(row, consumptions);
}

export function createTransfersRepository(tx: PgTx): CostTransferRepository {
  return {
    async insert(record): Promise<CostTransferInsertion> {
      const originId = record.originWarehouseId.value;
      const destinationId = record.destinationWarehouseId.value;
      const firstWarehouse = originId < destinationId ? originId : destinationId;
      const secondWarehouse = originId < destinationId ? destinationId : originId;
      await lockCostPair(tx, record.articleId.value, firstWarehouse);
      await lockCostPair(tx, record.articleId.value, secondWarehouse);
      await lockSource(tx, record.source.kind, record.source.referenceId);
      const inserted = await tx.client.query<{ id: string }>(
        `insert into valuation.cost_transfer_records
           (company_id, id, article_id, origin_warehouse_id, destination_warehouse_id,
            source_kind, source_reference_id, quantity, cost_minor_units, currency_code,
            currency_scale, origin_method, destination_method, occurred_at, recorded_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         on conflict (company_id, source_kind, source_reference_id) do nothing
         returning id`,
        [
          tx.companyId,
          record.id.value,
          record.articleId.value,
          record.originWarehouseId.value,
          record.destinationWarehouseId.value,
          record.source.kind,
          record.source.referenceId,
          record.quantity.toDecimal(),
          encodeMinorUnits(record.cost.minorUnits),
          record.cost.currency.code,
          record.cost.currency.scale,
          record.originMethod,
          record.destinationMethod,
          record.occurredAt.toISOString(),
          record.recordedAt.toISOString(),
        ],
      );
      if ((inserted.rowCount ?? 0) === 1) {
        for (const [sequence, layer] of record.consumedLayers.entries()) {
          await tx.client.query(
            `insert into valuation.cost_transfer_consumptions
               (company_id, cost_transfer_record_id, sequence, layer_id, quantity,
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
      const existing = await selectTransferBySourceWithConsumptions(tx, record.source);
      if (existing === null) {
        throw ValuationPostgresError.invalidRow(
          "cost transfer row disappeared after a source conflict",
        );
      }
      return { status: "alreadyRecorded", record: existing };
    },
    async findBySource(source) {
      await lockSource(tx, source.kind, source.referenceId);
      return selectTransferBySourceWithConsumptions(tx, source);
    },
    async list(filter: CostTransferFilter = {}) {
      const articleId = filter.articleId?.value ?? null;
      const warehouseId = filter.warehouseId?.value ?? null;
      const from = filter.from?.toISOString() ?? null;
      const to = filter.to?.toISOString() ?? null;
      const { rows: records } = await tx.client.query<CostTransferRow>(
        `select ${TRANSFER_COLUMNS}
           from valuation.cost_transfer_records
          where company_id = $1
            and ($2::text is null or article_id = $2)
            and ($3::text is null
                 or origin_warehouse_id = $3
                 or destination_warehouse_id = $3)
            and ($4::timestamptz is null or occurred_at >= $4)
            and ($5::timestamptz is null or occurred_at < $5)
          order by occurred_at asc, id collate "C" asc`,
        [tx.companyId, articleId, warehouseId, from, to],
      );
      if (records.length === 0) {
        return [];
      }
      const ids = records.map((row) => row.id);
      const { rows: consumptions } = await tx.client.query<BatchTransferConsumptionRow>(
        `select cost_transfer_record_id, ${CONSUMPTION_COLUMNS}
           from valuation.cost_transfer_consumptions
          where company_id = $1 and cost_transfer_record_id = any($2::text[])
          order by cost_transfer_record_id collate "C" asc, sequence asc`,
        [tx.companyId, ids],
      );
      const byRecord = new Map<string, ConsumptionRow[]>();
      for (const consumption of consumptions) {
        const list = byRecord.get(consumption.cost_transfer_record_id);
        if (list === undefined) {
          byRecord.set(consumption.cost_transfer_record_id, [consumption]);
        } else {
          list.push(consumption);
        }
      }
      return records.map((row) => transferFromRow(row, byRecord.get(row.id) ?? []));
    },
  };
}
