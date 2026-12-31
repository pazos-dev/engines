import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { appUrl, poolFor, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  money,
  seedWeightedStock,
} from "./support/environment.mjs";

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

test("read snapshot: runReadOnly keeps one repeatable snapshot across committed external changes", async () => {
  await withDatabase(async (_admin, app) => {
    const writerPool = poolFor(appUrl());
    const writerDb = PgValuationDb.fromPool(writerPool, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("write"),
    });
    const readerDb = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("read"),
    });
    try {
      const writer = createPgEnvironment(writerDb, { companyId: "company-a" });
      const reader = createPgEnvironment(readerDb, { companyId: "company-a" });
      await seedWeightedStock(writer);

      const observed = await readerDb.unitOfWork.runReadOnly(reader.scope, async (tx) => {
        const before = await tx.costStates.list();
        await withTimeout(
          writer.commands.recordEntry(
            entryDto({
              articleId: "article-2",
              source: { kind: "purchase", referenceId: "purchase-external" },
              quantity: "5",
              documentMoney: money("500.00"),
              occurredAt: "2026-01-03T10:00:00.000Z",
            }),
          ),
          5000,
          "writer blocked while the read snapshot was open",
        );
        const after = await tx.costStates.list();
        const nested = await readerDb.unitOfWork.runReadOnly(reader.scope, (innerTx) =>
          innerTx.costStates.list(),
        );
        return {
          before: before.map((state) => state.articleId.value),
          after: after.map((state) => state.articleId.value),
          nested: nested.map((state) => state.articleId.value),
        };
      });
      assert.deepEqual(observed.before, ["article-1"]);
      assert.deepEqual(observed.after, ["article-1"]);
      assert.deepEqual(observed.nested, ["article-1"]);

      const fresh = await reader.queries.inventoryValue({});
      assert.deepEqual(
        fresh.items.map((item) => item.articleId),
        ["article-1", "article-2"],
      );

      await assert.rejects(
        readerDb.unitOfWork.runReadOnly(reader.scope, async (tx) => {
          await tx.settings.saveFunctionalCurrency(USD);
        }),
        (error) => error.code === "25006",
      );
    } finally {
      await writerDb.close();
      await writerPool.end().catch(() => {});
      await readerDb.close();
    }
  });
});

test("read snapshot: inventoryValue never returns duplicate or missing stock under concurrent method switches", async () => {
  await withDatabase(async (_admin, app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("switch"),
    });
    try {
      const environment = createPgEnvironment(db, { companyId: "company-a" });
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "weighted-average" });
      await environment.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-initial" },
          quantity: "10",
          documentMoney: money("1000.00"),
          occurredAt: "2026-01-01T10:00:00.000Z",
        }),
      );
      await environment.commands.recordIssue(
        issueDto({
          source: { kind: "movement", referenceId: "sale-initial" },
          quantity: "10",
          occurredAt: "2026-01-01T11:00:00.000Z",
        }),
      );

      let running = true;
      const readerErrors = [];
      async function readerLoop() {
        for (;;) {
          if (!running) return;
          try {
            const observed = await environment.queries.inventoryValue({
              articleId: "article-1",
              warehouseId: "warehouse-1",
            });
            const matching = observed.items.filter(
              (item) => item.articleId === "article-1" && item.warehouseId === "warehouse-1",
            );
            assert.equal(matching.length, 1, "inventoryValue must list the pair exactly once");
            const item = matching[0];
            assert.ok(
              item.quantity === "0" || item.quantity === "10",
              `unexpected quantity ${item.quantity}`,
            );
            assert.deepEqual(item.value, item.quantity === "10" ? money("1000.00") : money("0.00"));
            assert.deepEqual(observed.totalValue, item.value);
          } catch (error) {
            readerErrors.push(error);
          }
        }
      }

      const readers = Array.from({ length: 4 }, () => readerLoop());
      try {
        let instant = Date.parse("2026-01-01T12:00:00.000Z");
        for (let index = 1; index <= 8; index += 1) {
          const method = index % 2 === 1 ? "fifo" : "weighted-average";
          await environment.commands.setConfig({ method });
          const entryTime = new Date(instant);
          instant += 60 * 60 * 1000;
          await environment.commands.recordEntry(
            entryDto({
              source: { kind: "purchase", referenceId: `purchase-switch-${index}` },
              quantity: "10",
              documentMoney: money("1000.00"),
              occurredAt: entryTime.toISOString(),
            }),
          );
          const issueTime = new Date(instant);
          instant += 60 * 60 * 1000;
          await environment.commands.recordIssue(
            issueDto({
              source: { kind: "movement", referenceId: `sale-switch-${index}` },
              quantity: "10",
              occurredAt: issueTime.toISOString(),
            }),
          );
        }
      } finally {
        running = false;
        await Promise.all(readers);
      }
      assert.deepEqual(
        readerErrors.map((error) => error.message),
        [],
      );
    } finally {
      await db.close();
    }
  });
});
