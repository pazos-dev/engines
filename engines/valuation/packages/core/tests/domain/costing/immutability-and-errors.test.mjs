import test from "node:test";
import assert from "node:assert/strict";
import {
  ClosedPeriod,
  ClosedPeriodError,
  ClosedPeriodId,
  CostAdjustment,
  CostAdjustmentError,
  CostAdjustmentId,
  CostEntry,
  CostEntryError,
  CostEntryId,
  CostLayerError,
  CostLayerId,
  CostMethodConfigError,
  CostMethodConfigId,
  CostOfSaleRecordError,
  CostOfSaleRecordId,
  CostOutflowRecordError,
  CostOutflowRecordId,
  CostTransferRecordError,
  CostTransferRecordId,
  DomainError,
  FifoCostStateError,
  MovementChronologyError,
  Quantity,
  SourceReference,
  WeightedAverageStateError,
} from "../../../dist/index.js";
import { USD, articleId, costEntry, money, warehouseId } from "../../support/fixtures.mjs";

test("entities and value objects freeze their state and copy input and output dates", () => {
  const occurredAt = new Date("2026-01-01T10:00:00.000Z");
  const recordedAt = new Date("2026-01-02T10:00:00.000Z");
  const entry = CostEntry.create({
    id: CostEntryId.from("entry-freeze"),
    articleId: articleId(),
    warehouseId: warehouseId(),
    source: SourceReference.create({ kind: "purchase", referenceId: "doc-freeze" }),
    quantity: Quantity.fromDecimal("2"),
    documentMoney: money("100.00"),
    functionalCurrency: USD,
    occurredAt,
    recordedAt,
  });
  occurredAt.setUTCFullYear(1999);
  recordedAt.setUTCFullYear(1999);
  assert.equal(entry.occurredAt.toISOString(), "2026-01-01T10:00:00.000Z");
  assert.equal(entry.recordedAt.toISOString(), "2026-01-02T10:00:00.000Z");
  const returnedOccurred = entry.occurredAt;
  returnedOccurred.setUTCFullYear(1998);
  assert.equal(entry.occurredAt.toISOString(), "2026-01-01T10:00:00.000Z");
  assert.equal(Object.isFrozen(entry), true);
  assert.equal(Object.isFrozen(entry.quantity), true);
  assert.equal(Object.isFrozen(entry.documentMoney), true);
  assert.throws(() => {
    entry.quantity = Quantity.fromDecimal("99");
  }, TypeError);

  const periodStart = new Date("2026-01-01T00:00:00.000Z");
  const periodEnd = new Date("2026-02-01T00:00:00.000Z");
  const period = ClosedPeriod.create({
    id: ClosedPeriodId.from("period-freeze"),
    startsAt: periodStart,
    endsAt: periodEnd,
    closedAt: "2026-02-02T00:00:00.000Z",
  });
  periodStart.setUTCFullYear(1999);
  assert.equal(period.startsAt.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(Object.isFrozen(period), true);
});

test("error catalog keeps named constructors with stable names and DomainError lineage", () => {
  const cases = [
    [ClosedPeriodError.invalidWindow(), "InvalidClosedPeriodWindowError"],
    [ClosedPeriodError.adjustmentInClosedPeriod(), "CostAdjustmentClosedPeriodError"],
    [CostAdjustmentError.invalidAmount(), "InvalidCostAdjustmentAmountError"],
    [CostAdjustmentError.zeroAmount(), "ZeroCostAdjustmentAmountError"],
    [CostAdjustmentError.invalidReason(), "InvalidCostAdjustmentReasonError"],
    [CostAdjustmentError.invalidSource(), "InvalidCostAdjustmentSourceError"],
    [CostAdjustmentError.invalidOccurredAt(), "InvalidCostAdjustmentOccurredAtError"],
    [CostAdjustmentError.invalidRecordedAt(), "InvalidCostAdjustmentRecordedAtError"],
    [CostAdjustmentError.scopeMismatch(), "CostAdjustmentScopeMismatchError"],
    [CostAdjustmentError.zeroStock(), "CostAdjustmentZeroStockError"],
    [CostAdjustmentError.negativeCost(), "CostAdjustmentNegativeCostError"],
    [CostAdjustmentError.targetRequired(), "CostAdjustmentTargetRequiredError"],
    [CostAdjustmentError.targetNotFound(), "CostAdjustmentTargetNotFoundError"],
    [CostAdjustmentError.negativeLayerCost(), "CostAdjustmentNegativeLayerCostError"],
    [CostEntryError.invalidQuantity(), "InvalidCostEntryQuantityError"],
    [CostEntryError.negativeMoney(), "NegativeCostEntryMoneyError"],
    [CostEntryError.missingExchangeRate(), "MissingCostEntryExchangeRateError"],
    [CostEntryError.invalidExchangeRate(), "InvalidCostEntryExchangeRateError"],
    [CostLayerError.insufficientQuantity(), "InsufficientCostLayerQuantityError"],
    [CostLayerError.negativeRemainingCost(), "NegativeCostLayerCostError"],
    [CostMethodConfigError.invalidMethod(), "InvalidCostMethodError"],
    [CostOfSaleRecordError.invalidConsumedLayers(), "InvalidCostOfSaleRecordConsumedLayersError"],
    [CostOutflowRecordError.invalidPurpose(), "InvalidCostOutflowPurposeError"],
    [CostOutflowRecordError.unexpectedTarget(), "UnexpectedCostOutflowTargetError"],
    [CostOutflowRecordError.consumedLayersMismatch(), "CostOutflowConsumedLayersMismatchError"],
    [CostTransferRecordError.sameWarehouse(), "SameCostTransferWarehouseError"],
    [CostTransferRecordError.consumedLayersMismatch(), "CostTransferConsumedLayersMismatchError"],
    [FifoCostStateError.duplicateEntry("entry-1"), "DuplicateFifoLayerEntryError"],
    [FifoCostStateError.unorderedLayers(), "UnorderedFifoCostLayersError"],
    [FifoCostStateError.insufficientQuantity(), "InsufficientFifoQuantityError"],
    [FifoCostStateError.insufficientEntryQuantity("entry-1"), "InsufficientFifoEntryQuantityError"],
    [MovementChronologyError.retroactive(), "RetroactiveMovementDateError"],
    [WeightedAverageStateError.insufficientQuantity(), "InsufficientWeightedAverageQuantityError"],
  ];
  for (const [error, name] of cases) {
    assert.equal(error instanceof DomainError, true, name);
    assert.equal(error.name, name);
  }
});

test("rejected operations do not leave partial state behind", () => {
  const entry = costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" });
  assert.equal(entry.quantity.toDecimal(), "10");
  assert.throws(
    () =>
      CostAdjustment.create({
        id: CostAdjustmentId.from("adjustment-bad"),
        articleId: articleId(),
        warehouseId: warehouseId(),
        source: SourceReference.create({ kind: "manual", referenceId: "adjustment-bad" }),
        amount: money("0.00"),
        reason: "Motivo",
        occurredAt: "2026-01-01T00:00:00.000Z",
        recordedAt: "2026-01-01T00:00:00.000Z",
      }),
    (error) => error instanceof DomainError && error.name === "ZeroCostAdjustmentAmountError",
  );
  assert.throws(
    () => CostLayerId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostLayerIdError",
  );
  assert.throws(
    () => CostMethodConfigId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostMethodConfigIdError",
  );
  assert.throws(
    () => CostOfSaleRecordId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostOfSaleRecordIdError",
  );
  assert.throws(
    () => CostOutflowRecordId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostOutflowRecordIdError",
  );
  assert.throws(
    () => CostTransferRecordId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostTransferRecordIdError",
  );
  assert.throws(
    () => CostAdjustmentId.from(""),
    (error) => error instanceof DomainError && error.name === "InvalidCostAdjustmentIdError",
  );
});
