import test from "node:test";
import assert from "node:assert/strict";
import { ClosedPeriod, ClosedPeriodId } from "../../dist/index.js";
import {
  adjustmentDto,
  assertApplicationError,
  assertDomainError,
  assertMoney,
  configure,
  createEnvironment,
  entryDto,
  moneyDto,
  seedWeightedStock,
} from "./support.mjs";

test("recordAdjustment applies an append-only adjustment and replays idempotently by key (DV4)", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  const dto = adjustmentDto({ amount: moneyDto("100.00"), idempotencyKey: "adjust-key-1" });

  const created = await environment.commands.recordAdjustment(dto);
  assert.equal(created.status, "created");
  assert.equal(created.adjustment.amount.minorUnits, "10000");
  assert.equal(created.adjustment.reason, "Freight correction");
  assert.equal(created.adjustment.targetEntryId, null);

  let current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assertMoney(current.value, "2600.00");
  assert.equal(current.unitCost, "130.000000000000");
  assert.equal((await environment.queries.costAdjustments({})).length, 1);

  const replay = await environment.commands.recordAdjustment(dto);
  assert.equal(replay.status, "alreadyRecorded");
  assert.equal(replay.adjustment.id, created.adjustment.id);
  current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assertMoney(current.value, "2600.00");
  assert.equal((await environment.queries.costAdjustments({})).length, 1);

  await assert.rejects(
    environment.commands.recordAdjustment({ ...dto, amount: moneyDto("90.00") }),
    (error) =>
      assertApplicationError(error, "IdempotencyKeyConflictError", "IDEMPOTENCY_KEY_CONFLICT"),
  );
  current = await environment.queries.unitCost({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assertMoney(current.value, "2600.00");
  assert.equal((await environment.queries.costAdjustments({})).length, 1);
});

test("recordAdjustment rejects adjustments that fall inside a closed period (DV4)", async () => {
  const environment = createEnvironment();
  await seedWeightedStock(environment);
  await environment.unitOfWork.run(environment.scope, (tx) =>
    tx.closedPeriods.save(
      ClosedPeriod.create({
        id: ClosedPeriodId.from("period-jan"),
        startsAt: "2026-01-01T00:00:00.000Z",
        endsAt: "2026-02-01T00:00:00.000Z",
        closedAt: "2026-02-02T00:00:00.000Z",
      }),
    ),
  );

  await assert.rejects(
    environment.commands.recordAdjustment(
      adjustmentDto({ occurredAt: "2026-01-15T10:00:00.000Z", idempotencyKey: "closed-key" }),
    ),
    (error) => assertDomainError(error, "CostAdjustmentClosedPeriodError"),
  );
  assert.equal((await environment.queries.costAdjustments({})).length, 0);
  assertMoney(
    (await environment.queries.unitCost({ articleId: "article-1", warehouseId: "warehouse-1" }))
      .value,
    "2500.00",
  );

  const outside = await environment.commands.recordAdjustment(
    adjustmentDto({
      occurredAt: "2026-02-01T00:00:00.000Z",
      amount: moneyDto("50.00"),
      idempotencyKey: "outside-key",
    }),
  );
  assert.equal(outside.status, "created");
  assert.equal((await environment.queries.costAdjustments({})).length, 1);
});

test("recordAdjustment requires an idempotency key and a FIFO target entry", async () => {
  const weighted = createEnvironment();
  await seedWeightedStock(weighted);
  await assert.rejects(
    weighted.commands.recordAdjustment(adjustmentDto({ idempotencyKey: "" })),
    (error) =>
      assertApplicationError(error, "InvalidIdempotencyKeyError", "INVALID_IDEMPOTENCY_KEY"),
  );

  const fifo = createEnvironment({ companyId: "company-fifo" });
  await configure(fifo, { method: "fifo" });
  const first = await fifo.commands.recordEntry(
    entryDto({
      source: { kind: "purchase", referenceId: "layer-1" },
      quantity: "10",
      documentMoney: moneyDto("1000.00"),
    }),
  );
  await assert.rejects(
    fifo.commands.recordAdjustment(adjustmentDto({ idempotencyKey: "fifo-missing-target" })),
    (error) => assertDomainError(error, "CostAdjustmentTargetRequiredError"),
  );
  const adjusted = await fifo.commands.recordAdjustment(
    adjustmentDto({
      targetEntryId: first.entry.id,
      amount: moneyDto("50.00"),
      idempotencyKey: "fifo-target",
    }),
  );
  assert.equal(adjusted.status, "created");
  const layers = await fifo.queries.costLayers({
    articleId: "article-1",
    warehouseId: "warehouse-1",
  });
  assertMoney(layers[0].remainingCost, "1050.00");
});
