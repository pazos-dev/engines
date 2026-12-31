import test from "node:test";
import assert from "node:assert/strict";
import {
  ClosedPeriod,
  ClosedPeriodError,
  ClosedPeriodId,
  CostAdjustment,
  CostAdjustmentId,
  CostAdjustmentRules,
  CostEntryId,
  CostOfSaleRecordId,
  DomainError,
  FifoCostState,
  Quantity,
  SourceReference,
  WeightedAverageState,
} from "../../../dist/index.js";
import { ARS, articleId, costEntry, money, warehouseId } from "../../support/fixtures.mjs";

function adjustment(overrides = {}) {
  const itemId = overrides.id ?? "adjustment-1";
  const source = Object.hasOwn(overrides, "source")
    ? overrides.source
    : SourceReference.create({ kind: "manual", referenceId: itemId });
  return CostAdjustment.create({
    id: CostAdjustmentId.from(itemId),
    articleId: articleId(overrides.articleId ?? "article-1"),
    warehouseId: warehouseId(overrides.warehouseId ?? "warehouse-1"),
    source,
    ...(overrides.targetEntryId !== undefined
      ? { targetEntryId: CostEntryId.from(overrides.targetEntryId) }
      : {}),
    amount: overrides.amount ?? money("100.00"),
    reason: overrides.reason ?? "Correccion de flete",
    occurredAt: overrides.occurredAt ?? "2026-01-15T10:00:00.000Z",
    recordedAt: overrides.recordedAt ?? "2026-01-16T10:00:00.000Z",
  });
}

function closedPeriod(overrides = {}) {
  return ClosedPeriod.create({
    id: ClosedPeriodId.from(overrides.id ?? "period-1"),
    startsAt: overrides.startsAt ?? "2026-01-01T00:00:00.000Z",
    endsAt: overrides.endsAt ?? "2026-02-01T00:00:00.000Z",
    closedAt: overrides.closedAt ?? "2026-02-02T00:00:00.000Z",
  });
}

test("cost adjustments validate append-only fields and reject invalid amounts or reasons", () => {
  const item = adjustment();
  assert.equal(item.amount.equals(money("100.00")), true);
  assert.equal(item.reason, "Correccion de flete");
  assert.equal(item.source.kind, "manual");
  assert.equal(item.source.referenceId, "adjustment-1");
  assert.equal(item.targetEntryId, undefined);
  assert.equal(Object.isFrozen(item), true);
  assert.equal(item.equals(adjustment({ amount: money("-5.00") })), true);
  assert.throws(
    () => adjustment({ source: undefined }),
    (error) => error instanceof DomainError && error.name === "InvalidCostAdjustmentSourceError",
  );
  assert.throws(
    () => adjustment({ source: "manual" }),
    (error) => error instanceof DomainError && error.name === "InvalidCostAdjustmentSourceError",
  );

  const negative = adjustment({ amount: money("-25.50") });
  assert.equal(negative.amount.equals(money("-25.50")), true);
  assert.throws(
    () => adjustment({ amount: money("0.00") }),
    (error) => error instanceof DomainError && error.name === "ZeroCostAdjustmentAmountError",
  );
  assert.throws(
    () => adjustment({ reason: " " }),
    (error) => error instanceof DomainError && error.name === "InvalidCostAdjustmentReasonError",
  );
  assert.throws(
    () => adjustment({ occurredAt: "bad-date" }),
    (error) =>
      error instanceof DomainError && error.name === "InvalidCostAdjustmentOccurredAtError",
  );
});

test("closed periods validate their window and reject adjustments inside them", () => {
  const period = closedPeriod();
  assert.equal(period.contains("2026-01-01T00:00:00.000Z"), true);
  assert.equal(period.contains("2026-01-31T23:59:59.999Z"), true);
  assert.equal(period.contains("2026-02-01T00:00:00.000Z"), false);
  assert.equal(period.contains("2025-12-31T23:59:59.999Z"), false);
  assert.equal(Object.isFrozen(period), true);

  assert.throws(
    () =>
      closedPeriod({ startsAt: "2026-02-01T00:00:00.000Z", endsAt: "2026-02-01T00:00:00.000Z" }),
    (error) => error instanceof DomainError && error.name === "InvalidClosedPeriodWindowError",
  );

  const inside = adjustment();
  assert.throws(
    () => CostAdjustmentRules.assertAdjustmentAllowed(inside, [period]),
    (error) =>
      error instanceof DomainError &&
      error instanceof ClosedPeriodError &&
      error.name === "CostAdjustmentClosedPeriodError",
  );
  assert.doesNotThrow(() => CostAdjustmentRules.assertAdjustmentAllowed(inside, []));
  assert.doesNotThrow(() =>
    CostAdjustmentRules.assertAdjustmentAllowed(
      adjustment({ occurredAt: "2026-02-01T00:00:00.000Z" }),
      [period],
    ),
  );
});

test("weighted average applies signed adjustments only while stock exists and keeps cost non-negative", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  const emptyState = start.receive(
    costEntry({ id: "entry-1", quantityText: "20", amount: "2500.00" }),
  );
  assert.throws(
    () => start.applyAdjustment(adjustment()),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentZeroStockError",
  );

  const raised = emptyState.applyAdjustment(adjustment({ amount: money("100.00") }));
  assert.equal(raised.totalCost.equals(money("2600.00")), true);
  assert.equal(raised.quantity.toDecimal(), "20");
  assert.equal(emptyState.totalCost.equals(money("2500.00")), true);

  const lowered = raised.applyAdjustment(
    adjustment({ id: "adjustment-2", amount: money("-50.00") }),
  );
  assert.equal(lowered.totalCost.equals(money("2550.00")), true);

  assert.throws(
    () => emptyState.applyAdjustment(adjustment({ amount: money("-2500.01") })),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentNegativeCostError",
  );
  assert.throws(
    () => emptyState.applyAdjustment(adjustment({ articleId: "article-2" })),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentScopeMismatchError",
  );
  assert.throws(
    () => emptyState.applyAdjustment(adjustment({ amount: money("10.00", ARS) })),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentCurrencyMismatchError",
  );
});

test("FIFO applies adjustments to a targeted layer with remaining stock and rejects missing or negative targets", () => {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  const state = start.receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }));
  assert.throws(
    () => state.applyAdjustment(adjustment()),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentTargetRequiredError",
  );
  assert.throws(
    () => state.applyAdjustment(adjustment({ targetEntryId: "entry-missing" })),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentTargetNotFoundError",
  );
  assert.throws(
    () =>
      state.applyAdjustment(adjustment({ targetEntryId: "entry-1", amount: money("-1000.01") })),
    (error) =>
      error instanceof DomainError && error.name === "CostAdjustmentNegativeLayerCostError",
  );
  assert.throws(
    () =>
      state.applyAdjustment(
        adjustment({ targetEntryId: "entry-1", articleId: "article-2", amount: money("10.00") }),
      ),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentScopeMismatchError",
  );

  const updated = state.applyAdjustment(
    adjustment({ targetEntryId: "entry-1", amount: money("50.00") }),
  );
  assert.equal(updated.layers[0].remainingCost.equals(money("1050.00")), true);
  assert.equal(state.layers[0].remainingCost.equals(money("1000.00")), true);

  const issued = updated.issue({
    id: CostOfSaleRecordId.from("sale-1"),
    source: SourceReference.create({ kind: "movement", referenceId: "sale-1" }),
    quantity: Quantity.fromDecimal("10"),
    occurredAt: "2026-01-20T00:00:00.000Z",
    recordedAt: "2026-01-20T00:00:00.000Z",
  });
  assert.throws(
    () =>
      issued.state.applyAdjustment(
        adjustment({ targetEntryId: "entry-1", amount: money("-1.00") }),
      ),
    (error) => error instanceof DomainError && error.name === "CostAdjustmentTargetNotFoundError",
  );
});
