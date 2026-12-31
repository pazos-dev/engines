import test from "node:test";
import assert from "node:assert/strict";

import { Decimal } from "@pazos-dev/money";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  listPgOutbox,
  money,
  outflowDto,
  seedWeightedStock,
  transferDto,
} from "./support/environment.mjs";

function createEnvironment(app, prefix = "id") {
  const db = PgValuationDb.fromPool(app, {
    clock: deterministicClock(),
    idGenerator: deterministicIds(prefix),
  });
  return { db, environment: createPgEnvironment(db, { companyId: "company-a" }) };
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function countRows(app, table) {
  return withCompanyClient(app, "company-a", async (client) => {
    const result = await client.query(
      `select count(*)::int as count from valuation.${table} where company_id = $1`,
      ["company-a"],
    );
    return result.rows[0].count;
  });
}

test("concurrency: opposite transfers on the same article never deadlock and preserve total quantity and cost", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app, "transfer");
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await environment.commands.recordEntry(
        entryDto({
          warehouseId: "warehouse-1",
          source: { kind: "purchase", referenceId: "stock-1" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );
      await environment.commands.recordEntry(
        entryDto({
          warehouseId: "warehouse-2",
          source: { kind: "purchase", referenceId: "stock-2" },
          quantity: "10",
          documentMoney: money("1500.00"),
          occurredAt: "2026-01-02T10:00:00.000Z",
        }),
      );

      for (let round = 0; round < 3; round += 1) {
        const occurredAt = new Date(
          Date.parse("2026-01-10T10:00:00.000Z") + round * 60_000,
        ).toISOString();
        const results = await withTimeout(
          Promise.all([
            environment.commands.recordTransfer(
              transferDto({
                originWarehouseId: "warehouse-1",
                destinationWarehouseId: "warehouse-2",
                referenceId: `transfer-ab-${round}`,
                quantity: "2",
                occurredAt,
              }),
            ),
            environment.commands.recordTransfer(
              transferDto({
                originWarehouseId: "warehouse-2",
                destinationWarehouseId: "warehouse-1",
                referenceId: `transfer-ba-${round}`,
                quantity: "2",
                occurredAt,
              }),
            ),
          ]),
          5000,
          "opposite transfers deadlocked",
        );
        assert.deepEqual(
          results.map((result) => result.status),
          ["created", "created"],
        );
      }

      const first = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const second = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(
        Decimal.fromDecimal(first.quantity).add(Decimal.fromDecimal(second.quantity)).toDecimal(),
        "20",
      );
      assert.equal(BigInt(first.value.minorUnits) + BigInt(second.value.minorUnits), 250000n);
      assert.equal(await countRows(app, "cost_transfer_records"), 6);
      assert.equal(await countRows(app, "cost_of_sale_records"), 0);
      assert.equal((await listPgOutbox(app, "company-a")).length, 6);
    } finally {
      await db.close();
    }
  });
});

test("concurrency: concurrent loss and issue for the last units have one winner and never leave negative stock", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app, "outflow");
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await environment.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "last-units" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );

      const settled = await Promise.allSettled([
        environment.commands.recordLoss(
          outflowDto({
            referenceId: "loss-last",
            quantity: "7",
            occurredAt: "2026-01-05T10:00:00.000Z",
          }),
        ),
        environment.commands.recordIssue(
          issueDto({
            referenceId: "sale-last",
            quantity: "7",
            occurredAt: "2026-01-05T10:00:00.000Z",
          }),
        ),
      ]);
      const fulfilled = settled.filter((result) => result.status === "fulfilled");
      const rejected = settled.filter((result) => result.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(fulfilled[0].value.status, "created");
      assert.equal(rejected[0].reason.name, "InsufficientWeightedAverageQuantityError");

      const current = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(current.quantity, "3");
      assert.deepEqual(current.value, money("300.00"));
      const outflowCount = await countRows(app, "cost_outflow_records");
      const saleCount = await countRows(app, "cost_of_sale_records");
      assert.equal(outflowCount + saleCount, 1);
      assert.equal((await listPgOutbox(app, "company-a")).length, 1);
    } finally {
      await db.close();
    }
  });
});

test("concurrency: same-source outflow, transfer and customer return each execute one effect and replay", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app, "same");
    try {
      await seedWeightedStock(environment);

      const lossDto = outflowDto({
        referenceId: "shared-loss-concurrent",
        quantity: "2",
        occurredAt: "2026-01-10T10:00:00.000Z",
      });
      const losses = await Promise.all([
        environment.commands.recordLoss(lossDto),
        environment.commands.recordLoss(lossDto),
      ]);
      assert.deepEqual(losses.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(losses[0].record.id, losses[1].record.id);
      assert.equal(await countRows(app, "cost_outflow_records"), 1);
      assert.equal((await listPgOutbox(app, "company-a")).length, 1);

      const transferPayload = transferDto({
        referenceId: "shared-transfer-concurrent",
        quantity: "2",
        occurredAt: "2026-01-11T10:00:00.000Z",
      });
      const transfers = await Promise.all([
        environment.commands.recordTransfer(transferPayload),
        environment.commands.recordTransfer(transferPayload),
      ]);
      assert.deepEqual(transfers.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(transfers[0].record.id, transfers[1].record.id);
      assert.equal(await countRows(app, "cost_transfer_records"), 1);
      assert.equal((await listPgOutbox(app, "company-a")).length, 2);

      const returnPayload = entryDto({
        source: { kind: "movement", referenceId: "shared-return-concurrent" },
        quantity: "2",
        documentMoney: money("200.00"),
        occurredAt: "2026-01-12T10:00:00.000Z",
      });
      const returns = await Promise.all([
        environment.commands.recordCustomerReturn(returnPayload),
        environment.commands.recordCustomerReturn(returnPayload),
      ]);
      assert.deepEqual(returns.map((result) => result.status).toSorted(), [
        "alreadyRecorded",
        "created",
      ]);
      assert.equal(returns[0].entry.id, returns[1].entry.id);
      assert.equal(await countRows(app, "cost_entries"), 3);
      assert.equal(await countRows(app, "cost_transfer_consumptions"), 0);
      assert.equal((await listPgOutbox(app, "company-a")).length, 3);

      const origin = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const destination = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(origin.quantity, "18");
      assert.deepEqual(origin.value, money("2200.00"));
      assert.equal(destination.quantity, "2");
      assert.deepEqual(destination.value, money("250.00"));
    } finally {
      await db.close();
    }
  });
});

test("concurrency: transfer and destination method change stay aligned through the shared config lock", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app, "config");
    try {
      await seedWeightedStock(environment);
      const settled = await Promise.allSettled([
        environment.commands.recordTransfer(
          transferDto({
            referenceId: "transfer-config-race",
            quantity: "4",
            occurredAt: "2026-01-10T10:00:00.000Z",
          }),
        ),
        environment.commands.setConfig({ method: "fifo", warehouseId: "warehouse-2" }),
      ]);
      assert.equal(settled[0].status, "fulfilled");
      const transfer = settled[0].value;
      assert.equal(transfer.status, "created");
      const destination = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      const origin = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(origin.quantity, "16");
      assert.equal(destination.quantity, "4");
      assert.deepEqual(destination.value, money("500.00"));
      if (settled[1].status === "fulfilled") {
        assert.equal(transfer.record.destinationMethod, "fifo");
        assert.equal(destination.method, "fifo");
      } else {
        assert.equal(settled[1].reason.name, "CostMethodConflictError");
        assert.equal(transfer.record.destinationMethod, "weighted-average");
        assert.equal(destination.method, "weighted-average");
      }
    } finally {
      await db.close();
    }
  });
});

test("concurrency: transfer and simultaneous entry into origin keep shared state consistent", async () => {
  await withDatabase(async (_admin, app) => {
    const { db, environment } = createEnvironment(app, "entry");
    try {
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await environment.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "entry-initial" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );
      const results = await Promise.all([
        environment.commands.recordTransfer(
          transferDto({
            referenceId: "transfer-entry-race",
            quantity: "4",
            occurredAt: "2026-01-10T10:00:00.000Z",
          }),
        ),
        environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: "entry-concurrent" },
            quantity: "5",
            documentMoney: money("500.00"),
            occurredAt: "2026-01-10T10:00:00.000Z",
          }),
        ),
      ]);
      assert.equal(results[0].status, "created");
      assert.equal(results[1].status, "created");
      const origin = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      const destination = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-2",
      });
      assert.equal(origin.quantity, "11");
      assert.deepEqual(origin.value, money("1100.00"));
      assert.equal(destination.quantity, "4");
      assert.deepEqual(destination.value, money("400.00"));
      assert.equal(await countRows(app, "cost_transfer_records"), 1);
    } finally {
      await db.close();
    }
  });
});
