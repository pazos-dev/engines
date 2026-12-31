import test from "node:test";
import assert from "node:assert/strict";
import { CostingQueries, runWithReadSnapshot } from "../../dist/index.js";
import {
  adjustmentDto,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  issueDto,
  moneyDto,
  seedWeightedStock,
  USD,
} from "./support.mjs";

test("inventoryValue lists states with filters and totals", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  await environment.commands.recordEntry(
    entryDto({
      articleId: "article-a",
      warehouseId: "warehouse-1",
      source: { kind: "purchase", referenceId: "purchase-a" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
    }),
  );
  await environment.commands.recordEntry(
    entryDto({
      articleId: "article-b",
      warehouseId: "warehouse-2",
      source: { kind: "purchase", referenceId: "purchase-b" },
      quantity: "5",
      documentMoney: moneyDto("750.00"),
    }),
  );

  const all = await environment.queries.inventoryValue({});
  assert.equal(all.items.length, 2);
  assertMoney(all.totalValue, "1750.00");
  assert.equal(all.items[0].articleId, "article-a");
  assert.equal(all.items[0].unitCost, "100.000000000000");
  assert.equal(all.items[1].articleId, "article-b");
  assert.equal(all.items[1].unitCost, "150.000000000000");

  const byArticle = await environment.queries.inventoryValue({ articleId: "article-b" });
  assert.equal(byArticle.items.length, 1);
  assert.equal(byArticle.items[0].articleId, "article-b");
  assertMoney(byArticle.totalValue, "750.00");

  const byWarehouse = await environment.queries.inventoryValue({ warehouseId: "warehouse-1" });
  assert.equal(byWarehouse.items.length, 1);
  assert.equal(byWarehouse.items[0].articleId, "article-a");
  assertMoney(byWarehouse.totalValue, "1000.00");
});

test("unitCost returns null when no state exists and costLayers follows the method", async () => {
  const weighted = createEnvironment();
  await seedWeightedStock(weighted);
  assert.equal(
    await weighted.queries.unitCost({ articleId: "missing", warehouseId: "warehouse-1" }),
    null,
  );
  assert.deepEqual(
    await weighted.queries.costLayers({ articleId: "article-1", warehouseId: "warehouse-1" }),
    [],
  );

  const fifo = createEnvironment({ companyId: "company-fifo" });
  await configure(fifo, { method: "fifo" });
  await fifo.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
    }),
  );
  const layers = await fifo.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assert.equal(layers.length, 1);
  assert.equal(layers[0].quantity, "10");
  assert.equal(layers[0].remainingQuantity, "10");
  assertMoney(layers[0].remainingCost, "1000.00");
  assert.equal(layers[0].sequence, 0);
});

test("costOfSales lists records by [from, to) period and includes total", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const first = await environment.commands.recordIssue(
    issueDto({
      referenceId: "sale-jan",
      quantity: "4",
      occurredAt: "2026-01-10T10:00:00.000Z",
    }),
  );
  const second = await environment.commands.recordIssue(
    issueDto({
      referenceId: "sale-feb",
      quantity: "2",
      occurredAt: "2026-02-01T00:00:00.000Z",
    }),
  );

  const january = await environment.queries.costOfSales({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
  assert.equal(january.records.length, 1);
  assert.equal(january.records[0].id, first.record.id);
  assert.equal(january.records[0].occurredAt, "2026-01-10T10:00:00.000Z");
  assertMoney(january.total, "500.00");

  const both = await environment.queries.costOfSales({
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-02T00:00:00.000Z",
  });
  assert.equal(both.records.length, 2);
  assert.equal(both.records[1].id, second.record.id);
  assertMoney(both.total, "750.00");

  const empty = await environment.queries.costOfSales({
    from: "2026-03-01T00:00:00.000Z",
    to: "2026-04-01T00:00:00.000Z",
  });
  assert.equal(empty.records.length, 0);
  assertMoney(empty.total, "0.00");

  await assert.rejects(
    environment.queries.costOfSales({
      from: "2026-02-01T00:00:00.000Z",
      to: "2026-01-01T00:00:00.000Z",
    }),
    (error) => error instanceof Error && error.name === "InvalidCostingQueryError",
  );
});

test("costAdjustments lists adjustments in deterministic order", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await environment.commands.recordAdjustment(
    adjustmentDto({
      articleId: "article-1",
      warehouseId: "warehouse-1",
      amount: moneyDto("100.00"),
      reason: "Freight correction",
      occurredAt: "2026-01-15T10:00:00.000Z",
      idempotencyKey: "adjust-1",
    }),
  );
  await environment.commands.recordAdjustment(
    adjustmentDto({
      articleId: "article-1",
      warehouseId: "warehouse-1",
      amount: moneyDto("-25.00"),
      reason: "Discount adjustment",
      occurredAt: "2026-01-10T10:00:00.000Z",
      idempotencyKey: "adjust-2",
    }),
  );

  const adjustments = await environment.queries.costAdjustments({});
  assert.equal(adjustments.length, 2);
  assert.equal(adjustments[0].reason, "Discount adjustment");
  assert.equal(adjustments[1].reason, "Freight correction");
  assert.equal(adjustments[0].targetEntryId, null);
});

test("queries run on the read-only snapshot when the unit of work provides one", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  let runCalls = 0;
  let readOnlyCalls = 0;
  const unitOfWork = {
    run(scope, work) {
      runCalls += 1;
      return environment.unitOfWork.run(scope, work);
    },
    runReadOnly(scope, work) {
      readOnlyCalls += 1;
      return environment.unitOfWork.runReadOnly(scope, work);
    },
  };

  await CostingQueries.unitCost(unitOfWork, environment.scope, {
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  await CostingQueries.inventoryValue(unitOfWork, environment.scope, {});
  await CostingQueries.costOfSales(unitOfWork, environment.scope, {
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
  });
  await CostingQueries.costLayers(unitOfWork, environment.scope, {
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  await CostingQueries.costAdjustments(unitOfWork, environment.scope, {});

  assert.equal(readOnlyCalls, 5);
  assert.equal(runCalls, 0);
});

test("runWithReadSnapshot falls back to run when the unit of work has no read snapshot", async () => {
  const environment = createEnvironment();
  await configure(environment, { method: "weighted-average" });
  let runCalls = 0;
  const unitOfWork = {
    run(scope, work) {
      runCalls += 1;
      return environment.unitOfWork.run(scope, work);
    },
  };

  const currency = await runWithReadSnapshot(unitOfWork, environment.scope, (tx) =>
    tx.settings.findFunctionalCurrency(),
  );

  assert.equal(currency?.code, "USD");
  assert.equal(runCalls, 1);
});

test("memory runReadOnly discards mutations and leaves stored state unchanged", async () => {
  const environment = createEnvironment();

  await environment.unitOfWork.runReadOnly(environment.scope, async (tx) => {
    await tx.settings.saveFunctionalCurrency(USD);
    const inside = await tx.settings.findFunctionalCurrency();
    assert.equal(inside?.code, "USD");
  });

  const persisted = await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.settings.findFunctionalCurrency(),
  );
  assert.equal(persisted, null);
});
