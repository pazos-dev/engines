import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { APPLICATION_TABLES, appRole, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  listPgOutbox,
  money,
} from "./support/environment.mjs";

function createEnvironment(app, prefix = "id") {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(prefix),
  });
  return {
    db,
    a: createPgEnvironment(db, { companyId: "company-a" }),
    b: createPgEnvironment(db, { companyId: "company-b" }),
  };
}

async function seedCompanies(environmentA, environmentB) {
  await environmentA.commands.setCurrency(USD);
  await environmentA.commands.setConfig({ method: "weighted-average" });
  await environmentA.commands.recordEntry(
    entryDto({
      articleId: "article-a",
      source: { kind: "purchase", referenceId: "purchase-shared" },
      quantity: "10",
      documentMoney: money("1000.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
      idempotencyKey: "shared-key",
    }),
  );
  await environmentA.commands.recordIssue(
    issueDto({
      articleId: "article-a",
      source: { kind: "movement", referenceId: "sale-shared" },
      quantity: "4",
      occurredAt: "2026-01-05T10:00:00.000Z",
      idempotencyKey: "shared-issue-key",
    }),
  );

  await environmentB.commands.setCurrency(USD);
  await environmentB.commands.setConfig({ method: "fifo" });
  await environmentB.commands.recordEntry(
    entryDto({
      articleId: "article-b",
      source: { kind: "purchase", referenceId: "purchase-shared" },
      quantity: "5",
      documentMoney: money("500.00"),
      occurredAt: "2026-01-01T10:00:00.000Z",
      idempotencyKey: "shared-key",
    }),
  );
  const bIssue = await environmentB.commands.recordIssue(
    issueDto({
      articleId: "article-b",
      source: { kind: "movement", referenceId: "sale-shared" },
      quantity: "2",
      occurredAt: "2026-01-05T10:00:00.000Z",
      idempotencyKey: "shared-issue-key",
    }),
  );
  return { bIssue };
}

test("RLS: companies stay isolated across reads, writes, rollbacks and pool reuse", async () => {
  await withDatabase(
    async (admin, app) => {
      const { db, a, b } = createEnvironment(app);
      try {
        const { bIssue } = await seedCompanies(a, b);

        const aCost = await a.queries.unitCost({
          articleId: "article-a",
          warehouseId: "warehouse-1",
        });
        const bCost = await b.queries.unitCost({
          articleId: "article-b",
          warehouseId: "warehouse-1",
        });
        assert.equal(aCost.quantity, "6");
        assert.deepEqual(aCost.value, money("600.00"));
        assert.equal(aCost.method, "weighted-average");
        assert.equal(bCost.quantity, "3");
        assert.deepEqual(bCost.value, money("300.00"));
        assert.equal(bCost.method, "fifo");

        assert.equal(
          await a.queries.unitCost({ articleId: "article-b", warehouseId: "warehouse-1" }),
          null,
        );
        assert.equal(
          await b.queries.unitCost({ articleId: "article-a", warehouseId: "warehouse-1" }),
          null,
        );
        assert.equal((await a.queries.inventoryValue({})).items.length, 1);
        assert.equal((await a.queries.inventoryValue({})).items[0].articleId, "article-a");
        assert.equal((await b.queries.inventoryValue({})).items[0].articleId, "article-b");
        assert.deepEqual(
          await a.queries.costLayers({ articleId: "article-a", warehouseId: "warehouse-1" }),
          [],
        );
        const bLayers = await b.queries.costLayers({
          articleId: "article-b",
          warehouseId: "warehouse-1",
        });
        assert.equal(bLayers.length, 1);
        assert.equal(bLayers[0].remainingQuantity, "3");
        assert.deepEqual(bLayers[0].remainingCost, money("300.00"));

        const aSales = await a.queries.costOfSales({
          from: "2026-01-01T00:00:00.000Z",
          to: "2026-02-01T00:00:00.000Z",
        });
        assert.equal(aSales.records.length, 1);
        assert.equal(aSales.records[0].articleId, "article-a");
        const bSales = await b.queries.costOfSales({
          from: "2026-01-01T00:00:00.000Z",
          to: "2026-02-01T00:00:00.000Z",
        });
        assert.equal(bSales.records.length, 1);
        assert.equal(bSales.records[0].articleId, "article-b");

        const aOutbox = await listPgOutbox(app, "company-a");
        const bOutbox = await listPgOutbox(app, "company-b");
        assert.equal(aOutbox.length, 1);
        assert.equal(bOutbox.length, 1);
        assert.equal(aOutbox[0].companyId, "company-a");
        assert.equal(bOutbox[0].companyId, "company-b");

        // Sin contexto: todas las lecturas devuelven cero filas y las escrituras fallan.
        const probe = await app.connect();
        try {
          for (const table of APPLICATION_TABLES) {
            const counted = await probe.query(`select count(*)::int as count from ${table}`);
            assert.equal(counted.rows[0].count, 0, `${table} without context`);
          }
          await assert.rejects(
            probe.query(
              `insert into valuation.method_configs (company_id, id, method, recorded_at)
               values ('company-a', 'no-context', 'weighted-average', now())`,
            ),
            (error) => error.code === "42501",
          );
          const updated = await probe.query(
            `update valuation.settings set functional_currency_code = 'ARS'
              where company_id = 'company-a'`,
          );
          assert.equal(updated.rowCount, 0);
        } finally {
          probe.release();
        }

        // Contexto de A: no puede escribir filas de B ni mover las propias; la FK compuesta cruza mal.
        const cross = await app.connect();
        try {
          await cross.query("begin");
          await cross.query("select set_config('app.company_id', $1, true)", ["company-a"]);
          await cross.query("savepoint expected_insert");
          await assert.rejects(
            cross.query(
              `insert into valuation.method_configs (company_id, id, method, recorded_at)
               values ('company-b', 'cross-insert', 'fifo', now())`,
            ),
            (error) => error.code === "42501",
          );
          await cross.query("rollback to savepoint expected_insert");

          const foreignUpdate = await cross.query(
            `update valuation.method_configs set method = 'fifo'
              where company_id = 'company-b'`,
          );
          assert.equal(foreignUpdate.rowCount, 0);

          await cross.query("savepoint expected_move");
          await assert.rejects(
            cross.query(
              `update valuation.method_configs set company_id = 'company-b'
                where company_id = 'company-a'`,
            ),
            (error) => error.code === "42501",
          );
          await cross.query("rollback to savepoint expected_move");

          await cross.query("savepoint expected_fk");
          await assert.rejects(
            cross.query(
              `insert into valuation.outbox_delivery
                 (company_id, producer, message_id, consumer)
               values ('company-a', 'valuation', $1, 'host')`,
              [`cost-of-sale:${bIssue.record.id}`],
            ),
            (error) => error.code === "23503",
          );
          await cross.query("rollback to savepoint expected_fk");
          await cross.query("commit");
        } catch (error) {
          await cross.query("rollback").catch(() => {});
          throw error;
        } finally {
          cross.release();
        }

        // Alternancia despues de un rollback sobre el pool de una sola conexion.
        const rollback = await app.connect();
        try {
          await rollback.query("begin");
          await rollback.query("select set_config('app.company_id', $1, true)", ["company-a"]);
          const seen = await rollback.query(
            "select count(*)::int as count from valuation.cost_entries",
          );
          assert.equal(seen.rows[0].count, 1);
          await rollback.query("rollback");
        } finally {
          rollback.release();
        }
        assert.equal(
          (await b.queries.unitCost({ articleId: "article-b", warehouseId: "warehouse-1" }))
            .quantity,
          "3",
        );
        assert.equal(
          (await a.queries.unitCost({ articleId: "article-a", warehouseId: "warehouse-1" }))
            .quantity,
          "6",
        );

        // El rol de aplicacion no es owner ni tiene BYPASSRLS.
        const role = await admin.query(
          "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
          [appRole],
        );
        assert.equal(role.rows[0].rolbypassrls, false);
        assert.equal(role.rows[0].rolsuper, false);
        for (const qualified of APPLICATION_TABLES) {
          const table = qualified.split(".")[1];
          const owner = await admin.query(
            "select tableowner from pg_tables where schemaname = 'valuation' and tablename = $1",
            [table],
          );
          assert.notEqual(owner.rows[0].tableowner, appRole, `${table} owned by app role`);
        }
      } finally {
        await db.close();
      }
    },
    { max: 1 },
  );
});

test("RLS: a background job uses the company stored in its persisted row", async () => {
  await withDatabase(async (admin, app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("job"),
    });
    const a = createPgEnvironment(db, { companyId: "company-a" });
    const b = createPgEnvironment(db, { companyId: "company-b" });
    try {
      await a.commands.setCurrency(USD);
      await a.commands.setConfig({ method: "weighted-average" });
      await a.commands.recordEntry(
        entryDto({
          articleId: "only-a",
          source: { kind: "purchase", referenceId: "job-purchase-a" },
        }),
      );
      await b.commands.setCurrency(USD);
      await b.commands.setConfig({ method: "weighted-average" });
      await b.commands.recordEntry(
        entryDto({
          articleId: "only-b",
          source: { kind: "purchase", referenceId: "job-purchase-b" },
        }),
      );

      await admin.query(
        `insert into public.valuation_test_jobs (job_id, company_id)
         values ('job-a', 'company-a'), ('job-b', 'company-b')`,
      );

      for (const [jobId, expected] of [
        ["job-a", "only-a"],
        ["job-b", "only-b"],
      ]) {
        const job = await app.query(
          "select job_id, company_id from public.valuation_test_jobs where job_id = $1",
          [jobId],
        );
        assert.equal(job.rows.length, 1);
        const jobEnvironment = createPgEnvironment(db, {
          companyId: job.rows[0].company_id,
        });
        const items = (await jobEnvironment.queries.inventoryValue({})).items;
        assert.deepEqual(
          items.map((item) => item.articleId),
          [expected],
        );
      }
    } finally {
      await db.close();
    }
  });
});
