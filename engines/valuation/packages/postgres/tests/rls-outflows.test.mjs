import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  money,
  outflowDto,
  transferDto,
} from "./support/environment.mjs";

const NEW_TABLES = [
  "cost_outflow_records",
  "cost_outflow_consumptions",
  "cost_transfer_records",
  "cost_transfer_consumptions",
];

async function seedCompany(app, companyId, prefix) {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(prefix),
  });
  const environment = createPgEnvironment(db, { companyId });
  await environment.commands.setCurrency(USD);
  await environment.commands.setConfig({ method: "fifo" });
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: money("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-2" },
      quantity: "10",
      documentMoney: money("1500.00"),
      occurredAt: "2026-01-02T10:00:00.000Z",
    }),
  );
  const service = await environment.commands.recordServiceConsumption(
    outflowDto({
      referenceId: "service-shared",
      quantity: "12",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  const transfer = await environment.commands.recordTransfer(
    transferDto({
      referenceId: "transfer-shared",
      quantity: "4",
      occurredAt: "2026-01-11T10:00:00.000Z",
    }),
  );
  return { db, environment, service, transfer };
}

test("RLS: companies only see their own outflows, transfers and consumptions", async () => {
  await withDatabase(async (_admin, app) => {
    const a = await seedCompany(app, "company-a", "a");
    const b = await seedCompany(app, "company-b", "b");
    try {
      assert.notEqual(a.service.record.id, b.service.record.id);
      assert.notEqual(a.transfer.record.id, b.transfer.record.id);

      const aOutflows = await a.environment.queries.costOutflows({});
      const bOutflows = await b.environment.queries.costOutflows({});
      assert.equal(aOutflows.records.length, 1);
      assert.equal(bOutflows.records.length, 1);
      assert.equal(aOutflows.records[0].id, a.service.record.id);
      assert.equal(bOutflows.records[0].id, b.service.record.id);
      assert.equal(aOutflows.records[0].consumedLayers.length, 2);
      assert.equal(bOutflows.records[0].consumedLayers.length, 2);

      const aTransfers = await a.environment.queries.costTransfers({});
      const bTransfers = await b.environment.queries.costTransfers({});
      assert.equal(aTransfers.records.length, 1);
      assert.equal(bTransfers.records.length, 1);
      assert.equal(aTransfers.records[0].id, a.transfer.record.id);
      assert.equal(bTransfers.records[0].id, b.transfer.record.id);
      assert.equal(aTransfers.records[0].consumedLayers.length, 1);
      assert.equal(bTransfers.records[0].consumedLayers.length, 1);

      for (const [companyId, otherId] of [
        ["company-a", "company-b"],
        ["company-b", "company-a"],
      ]) {
        const counts = await withCompanyClient(app, companyId, async (client) => {
          const result = {};
          for (const table of NEW_TABLES) {
            const total = await client.query(
              `select count(*)::int as count from valuation.${table}`,
            );
            const foreign = await client.query(
              `select count(*)::int as count from valuation.${table} where company_id = $1`,
              [otherId],
            );
            result[table] = [total.rows[0].count, foreign.rows[0].count];
          }
          return result;
        });
        assert.deepEqual(counts, {
          cost_outflow_records: [1, 0],
          cost_outflow_consumptions: [2, 0],
          cost_transfer_records: [1, 0],
          cost_transfer_consumptions: [1, 0],
        });
      }
    } finally {
      await a.db.close();
      await b.db.close();
    }
  });
});

test("RLS: new tables deny access without context and reject foreign company writes and cross-company FKs", async () => {
  await withDatabase(async (_admin, app) => {
    const a = await seedCompany(app, "company-a", "a");
    const b = await seedCompany(app, "company-b", "b");
    try {
      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(
            `select count(*)::int as count from valuation.${table}`,
          );
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into valuation.cost_outflow_records
               (company_id, id, purpose, article_id, warehouse_id, source_kind,
                source_reference_id, quantity, cost_minor_units, currency_code, currency_scale,
                method, target_entry_id, occurred_at, recorded_at)
             values ('company-a', 'no-context-outflow', 'loss', 'article-1', 'warehouse-1',
                     'movement', 'no-context-ref', '1', 100, 'USD', 2, 'weighted-average', null,
                     '2026-01-12T00:00:00.000Z', '2026-01-12T00:00:00.000Z')`,
          ),
          (error) => error.code === "42501",
        );
        await assert.rejects(
          probe.query(
            `insert into valuation.cost_transfer_records
               (company_id, id, article_id, origin_warehouse_id, destination_warehouse_id,
                source_kind, source_reference_id, quantity, cost_minor_units, currency_code,
                currency_scale, origin_method, destination_method, occurred_at, recorded_at)
             values ('company-a', 'no-context-transfer', 'article-1', 'warehouse-1',
                     'warehouse-2', 'movement', 'no-context-transfer-ref', '1', 100, 'USD', 2,
                     'weighted-average', 'weighted-average', '2026-01-12T00:00:00.000Z',
                     '2026-01-12T00:00:00.000Z')`,
          ),
          (error) => error.code === "42501",
        );
      } finally {
        probe.release();
      }

      const cross = await app.connect();
      try {
        await cross.query("begin");
        await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
        await cross.query("savepoint foreign_outflow");
        await assert.rejects(
          cross.query(
            `insert into valuation.cost_outflow_records
               (company_id, id, purpose, article_id, warehouse_id, source_kind,
                source_reference_id, quantity, cost_minor_units, currency_code, currency_scale,
                method, target_entry_id, occurred_at, recorded_at)
             values ('company-b', 'cross-outflow', 'loss', 'article-1', 'warehouse-1',
                     'movement', 'cross-ref', '1', 100, 'USD', 2, 'weighted-average', null,
                     '2026-01-12T00:00:00.000Z', '2026-01-12T00:00:00.000Z')`,
          ),
          (error) => error.code === "42501",
        );
        await cross.query("rollback to savepoint foreign_outflow");

        await cross.query("savepoint foreign_transfer");
        await assert.rejects(
          cross.query(
            `insert into valuation.cost_transfer_records
               (company_id, id, article_id, origin_warehouse_id, destination_warehouse_id,
                source_kind, source_reference_id, quantity, cost_minor_units, currency_code,
                currency_scale, origin_method, destination_method, occurred_at, recorded_at)
             values ('company-b', 'cross-transfer', 'article-1', 'warehouse-1', 'warehouse-2',
                     'movement', 'cross-transfer-ref', '1', 100, 'USD', 2, 'weighted-average',
                     'weighted-average', '2026-01-12T00:00:00.000Z',
                     '2026-01-12T00:00:00.000Z')`,
          ),
          (error) => error.code === "42501",
        );
        await cross.query("rollback to savepoint foreign_transfer");

        const updatedOutflow = await cross.query(
          "update valuation.cost_outflow_records set quantity = '2' where company_id = 'company-b'",
        );
        assert.equal(updatedOutflow.rowCount, 0);
        const deletedTransfer = await cross.query(
          "delete from valuation.cost_transfer_records where company_id = 'company-b'",
        );
        assert.equal(deletedTransfer.rowCount, 0);

        await cross.query("savepoint cross_fk_outflow");
        await assert.rejects(
          cross.query(
            `insert into valuation.cost_outflow_consumptions
               (company_id, cost_outflow_record_id, sequence, layer_id, quantity,
                cost_minor_units, currency_code, currency_scale)
             values ('company-a', $1, 0, 'layer-x', '1', 100, 'USD', 2)`,
            [b.service.record.id],
          ),
          (error) => error.code === "23503",
        );
        await cross.query("rollback to savepoint cross_fk_outflow");

        await cross.query("savepoint cross_fk_transfer");
        await assert.rejects(
          cross.query(
            `insert into valuation.cost_transfer_consumptions
               (company_id, cost_transfer_record_id, sequence, layer_id, quantity,
                cost_minor_units, currency_code, currency_scale)
             values ('company-a', $1, 0, 'layer-x', '1', 100, 'USD', 2)`,
            [b.transfer.record.id],
          ),
          (error) => error.code === "23503",
        );
        await cross.query("rollback to savepoint cross_fk_transfer");
        await cross.query("commit");
      } catch (error) {
        await cross.query("rollback").catch(() => {});
        throw error;
      } finally {
        cross.release();
      }

      assert.equal((await a.environment.queries.costOutflows({})).records.length, 1);
      assert.equal((await b.environment.queries.costOutflows({})).records.length, 1);
    } finally {
      await a.db.close();
      await b.db.close();
    }
  });
});
