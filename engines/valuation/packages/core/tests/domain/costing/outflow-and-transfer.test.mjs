import test from "node:test";
import assert from "node:assert/strict";
import {
  COST_OUTFLOW_PURPOSES,
  CostEntryId,
  CostLayer,
  CostLayerId,
  CostOutflowRecord,
  CostOutflowRecordId,
  CostTransferRecord,
  CostTransferRecordId,
  DomainError,
  FifoCostState,
  Quantity,
  SourceReference,
  WeightedAverageState,
} from "../../../dist/index.js";
import { ARS, articleId, costEntry, money, warehouseId } from "../../support/fixtures.mjs";

function source(kind = "movement", referenceId = "outflow-1") {
  return SourceReference.create({ kind, referenceId });
}

function consumedLayer(layerId, quantity, amount) {
  return {
    layerId: CostLayerId.from(layerId),
    quantity: Quantity.fromDecimal(quantity),
    cost: money(amount),
  };
}

function outflowProps(overrides = {}) {
  return {
    id: CostOutflowRecordId.from(overrides.id ?? "outflow-record-1"),
    purpose: overrides.purpose ?? "loss",
    articleId: articleId(),
    warehouseId: warehouseId(),
    source: overrides.source ?? source(),
    quantity: Quantity.fromDecimal(overrides.quantity ?? "4"),
    cost: overrides.cost ?? money("400.00"),
    method: overrides.method ?? "fifo",
    consumedLayers: overrides.consumedLayers ?? [
      consumedLayer(overrides.layerId ?? "layer-1", "4", "400.00"),
    ],
    ...(overrides.targetEntryId === undefined ? {} : { targetEntryId: overrides.targetEntryId }),
    occurredAt: overrides.occurredAt ?? "2026-01-05T10:00:00.000Z",
    recordedAt: overrides.recordedAt ?? "2026-01-05T10:00:00.000Z",
  };
}

function transferProps(overrides = {}) {
  return {
    id: CostTransferRecordId.from(overrides.id ?? "transfer-record-1"),
    articleId: articleId(),
    originWarehouseId: warehouseId(overrides.originWarehouseId ?? "warehouse-1"),
    destinationWarehouseId: warehouseId(overrides.destinationWarehouseId ?? "warehouse-2"),
    source: overrides.source ?? source("movement", "transfer-1"),
    quantity: Quantity.fromDecimal(overrides.quantity ?? "4"),
    cost: overrides.cost ?? money("400.00"),
    originMethod: overrides.originMethod ?? "fifo",
    destinationMethod: overrides.destinationMethod ?? "weighted-average",
    consumedLayers: overrides.consumedLayers ?? [
      consumedLayer(overrides.layerId ?? "layer-1", "4", "400.00"),
    ],
    occurredAt: overrides.occurredAt ?? "2026-01-05T10:00:00.000Z",
    recordedAt: overrides.recordedAt ?? "2026-01-05T10:00:00.000Z",
  };
}

test("CostOutflowRecord validates purpose, target semantics, consumed layers and freezes", () => {
  assert.deepEqual(COST_OUTFLOW_PURPOSES, ["loss", "service-consumption", "purchase-return"]);
  const record = CostOutflowRecord.create(outflowProps());
  assert.equal(record.purpose, "loss");
  assert.equal(record.targetEntryId, undefined);
  assert.equal(Object.isFrozen(record), true);
  assert.equal(Object.isFrozen(record.consumedLayers), true);
  assert.equal(Object.isFrozen(record.consumedLayers[0]), true);

  assert.throws(
    () => CostOutflowRecord.create(outflowProps({ purpose: "sale" })),
    (error) => error instanceof DomainError && error.name === "InvalidCostOutflowPurposeError",
  );

  const purchaseReturn = CostOutflowRecord.create(
    outflowProps({
      purpose: "purchase-return",
      targetEntryId: CostEntryId.from("entry-1"),
    }),
  );
  assert.equal(purchaseReturn.targetEntryId.value, "entry-1");

  assert.throws(
    () =>
      CostOutflowRecord.create(
        outflowProps({
          purpose: "loss",
          targetEntryId: CostEntryId.from("entry-1"),
        }),
      ),
    (error) => error instanceof DomainError && error.name === "UnexpectedCostOutflowTargetError",
  );

  const weighted = CostOutflowRecord.create(
    outflowProps({ method: "weighted-average", consumedLayers: [] }),
  );
  assert.equal(weighted.method, "weighted-average");

  assert.throws(
    () => CostOutflowRecord.create(outflowProps({ method: "fifo", consumedLayers: [] })),
    (error) => error instanceof DomainError && error.name === "MissingFifoCostOutflowLayersError",
  );
  assert.throws(
    () =>
      CostOutflowRecord.create(
        outflowProps({
          method: "weighted-average",
          consumedLayers: [consumedLayer("layer-1", "4", "400.00")],
        }),
      ),
    (error) =>
      error instanceof DomainError &&
      error.name === "UnexpectedWeightedAverageCostOutflowLayersError",
  );
  assert.throws(
    () =>
      CostOutflowRecord.create(
        outflowProps({
          quantity: "4",
          cost: money("400.00"),
          consumedLayers: [consumedLayer("layer-1", "3", "400.00")],
        }),
      ),
    (error) =>
      error instanceof DomainError && error.name === "CostOutflowConsumedLayersMismatchError",
  );
  assert.throws(
    () => CostOutflowRecord.create(outflowProps({ cost: money("-1.00") })),
    (error) => error instanceof DomainError && error.name === "NegativeCostOutflowRecordCostError",
  );
});

test("CostTransferRecord validates origin and destination warehouses, methods and layers", () => {
  const record = CostTransferRecord.create(transferProps());
  assert.equal(record.originMethod, "fifo");
  assert.equal(record.destinationMethod, "weighted-average");
  assert.equal(Object.isFrozen(record), true);
  assert.equal(Object.isFrozen(record.consumedLayers), true);

  assert.throws(
    () => CostTransferRecord.create(transferProps({ destinationWarehouseId: "warehouse-1" })),
    (error) => error instanceof DomainError && error.name === "SameCostTransferWarehouseError",
  );

  const weightedOrigin = CostTransferRecord.create(
    transferProps({
      originMethod: "weighted-average",
      destinationMethod: "fifo",
      consumedLayers: [],
    }),
  );
  assert.equal(weightedOrigin.consumedLayers.length, 0);

  assert.throws(
    () => CostTransferRecord.create(transferProps({ originMethod: "fifo", consumedLayers: [] })),
    (error) => error instanceof DomainError && error.name === "MissingFifoCostTransferLayersError",
  );
  assert.throws(
    () =>
      CostTransferRecord.create(
        transferProps({
          originMethod: "weighted-average",
          consumedLayers: [consumedLayer("layer-1", "4", "400.00")],
        }),
      ),
    (error) =>
      error instanceof DomainError &&
      error.name === "UnexpectedWeightedAverageCostTransferLayersError",
  );
  assert.throws(
    () =>
      CostTransferRecord.create(
        transferProps({
          quantity: "4",
          cost: money("400.00"),
          consumedLayers: [consumedLayer("layer-1", "3", "400.00")],
        }),
      ),
    (error) =>
      error instanceof DomainError && error.name === "CostTransferConsumedLayersMismatchError",
  );
  assert.throws(
    () => CostTransferRecord.create(transferProps({ cost: money("-1.00") })),
    (error) => error instanceof DomainError && error.name === "NegativeCostTransferRecordCostError",
  );
});

test("weighted average consumeQuantity prorates HALF_UP and reconciles exactly", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  const stocked = start
    .receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }))
    .receive(costEntry({ id: "entry-2", quantityText: "10", amount: "1500.00" }));

  const consumed = stocked.consumeQuantity(Quantity.fromDecimal("4"));
  assert.equal(consumed.cost.equals(money("500.00")), true);
  assert.equal(consumed.state.quantity.toDecimal(), "16");
  assert.equal(consumed.state.totalCost.equals(money("2000.00")), true);

  const three = start.receive(costEntry({ id: "entry-3", quantityText: "3", amount: "100.00" }));
  const partial = three.consumeQuantity(Quantity.fromDecimal("1"));
  assert.equal(partial.cost.equals(money("33.33")), true);
  assert.equal(partial.state.totalCost.equals(money("66.67")), true);
  assert.equal(partial.cost.add(partial.state.totalCost).equals(money("100.00")), true);
  assert.equal(partial.state.quantity.toDecimal(), "2");

  const rest = partial.state.consumeQuantity(Quantity.fromDecimal("2"));
  assert.equal(rest.cost.equals(money("66.67")), true);
  assert.equal(rest.state.quantity.toDecimal(), "0");
  assert.equal(rest.state.totalCost.equals(money("0.00")), true);
  assert.equal(partial.cost.add(rest.cost).equals(money("100.00")), true);

  assert.throws(
    () => stocked.consumeQuantity(Quantity.fromDecimal("20.01")),
    (error) =>
      error instanceof DomainError && error.name === "InsufficientWeightedAverageQuantityError",
  );
  assert.equal(stocked.quantity.toDecimal(), "20");
  assert.equal(stocked.totalCost.equals(money("2500.00")), true);
});

test("weighted average receiveCost adds quantity and cost and validates currency and amount", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  const received = start.receiveCost(Quantity.fromDecimal("5"), money("500.00"));
  assert.equal(received.quantity.toDecimal(), "5");
  assert.equal(received.totalCost.equals(money("500.00")), true);
  const next = received.receiveCost(Quantity.fromDecimal("5"), money("750.00"));
  assert.equal(next.quantity.toDecimal(), "10");
  assert.equal(next.totalCost.equals(money("1250.00")), true);

  assert.throws(
    () => received.receiveCost(Quantity.fromDecimal("1"), money("1.00", ARS)),
    (error) =>
      error instanceof DomainError && error.name === "WeightedAverageCurrencyMismatchError",
  );
  assert.throws(
    () => received.receiveCost(Quantity.fromDecimal("1"), money("-1.00")),
    (error) => error instanceof DomainError && error.name === "InvalidWeightedAverageCostError",
  );
});

test("FIFO consumeQuantity returns exact cost and consumed layers in order", () => {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  const stocked = start
    .receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }))
    .receive(costEntry({ id: "entry-2", quantityText: "10", amount: "1500.00" }));

  const consumed = stocked.consumeQuantity(Quantity.fromDecimal("12"));
  assert.equal(consumed.cost.equals(money("1300.00")), true);
  assert.equal(consumed.consumedLayers.length, 2);
  assert.equal(consumed.consumedLayers[0].layerId.value, "entry-1");
  assert.equal(consumed.consumedLayers[0].quantity.toDecimal(), "10");
  assert.equal(consumed.consumedLayers[0].cost.equals(money("1000.00")), true);
  assert.equal(consumed.consumedLayers[1].layerId.value, "entry-2");
  assert.equal(consumed.consumedLayers[1].quantity.toDecimal(), "2");
  assert.equal(consumed.consumedLayers[1].cost.equals(money("300.00")), true);
  assert.equal(consumed.state.layers[0].remainingQuantity.toDecimal(), "0");
  assert.equal(consumed.state.layers[1].remainingQuantity.toDecimal(), "8");
  assert.equal(consumed.state.layers[1].remainingCost.equals(money("1200.00")), true);
  assert.equal(stocked.layers[0].remainingQuantity.toDecimal(), "10");

  assert.throws(
    () => stocked.consumeQuantity(Quantity.fromDecimal("20.01")),
    (error) => error instanceof DomainError && error.name === "InsufficientFifoQuantityError",
  );
});

test("FIFO consumeFromEntry consumes only the target entry layers and rejects insufficient target", () => {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  const stocked = start
    .receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }))
    .receive(costEntry({ id: "entry-2", quantityText: "10", amount: "1500.00" }));

  const consumed = stocked.consumeFromEntry(CostEntryId.from("entry-2"), Quantity.fromDecimal("4"));
  assert.equal(consumed.cost.equals(money("600.00")), true);
  assert.equal(consumed.consumedLayers.length, 1);
  assert.equal(consumed.consumedLayers[0].layerId.value, "entry-2");
  assert.equal(consumed.consumedLayers[0].quantity.toDecimal(), "4");
  assert.equal(consumed.state.layers[0].remainingQuantity.toDecimal(), "10");
  assert.equal(consumed.state.layers[0].remainingCost.equals(money("1000.00")), true);
  assert.equal(consumed.state.layers[1].remainingQuantity.toDecimal(), "6");
  assert.equal(consumed.state.layers[1].remainingCost.equals(money("900.00")), true);

  assert.throws(
    () => stocked.consumeFromEntry(CostEntryId.from("entry-2"), Quantity.fromDecimal("11")),
    (error) => error instanceof DomainError && error.name === "InsufficientFifoEntryQuantityError",
  );
  assert.throws(
    () => stocked.consumeFromEntry(CostEntryId.from("missing"), Quantity.fromDecimal("1")),
    (error) => error instanceof DomainError && error.name === "InsufficientFifoEntryQuantityError",
  );
  assert.equal(stocked.layers[1].remainingQuantity.toDecimal(), "10");
});

test("FIFO receiveCostChunks continues sequence and validates currency and ordering", () => {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  const first = start.receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }));
  const received = first.receiveCostChunks([
    {
      id: CostLayerId.from("chunk-layer-1"),
      entryId: CostEntryId.from("transfer-1:0"),
      quantity: Quantity.fromDecimal("4"),
      cost: money("400.00"),
      source: source("movement", "transfer-1"),
      occurredAt: new Date("2026-01-10T10:00:00.000Z"),
      recordedAt: new Date("2026-01-10T10:00:00.000Z"),
    },
    {
      id: CostLayerId.from("chunk-layer-2"),
      entryId: CostEntryId.from("transfer-1:1"),
      quantity: Quantity.fromDecimal("2"),
      cost: money("300.00"),
      source: source("movement", "transfer-1"),
      occurredAt: new Date("2026-01-10T10:00:00.000Z"),
      recordedAt: new Date("2026-01-10T10:00:00.000Z"),
    },
  ]);
  assert.equal(received.layers.length, 3);
  assert.equal(received.layers[1].sequence, 1);
  assert.equal(received.layers[2].sequence, 2);
  assert.equal(received.layers[1].entryId.value, "transfer-1:0");
  assert.equal(received.layers[1].remainingCost.equals(money("400.00")), true);
  assert.equal(received.layers[2].remainingQuantity.toDecimal(), "2");

  assert.throws(
    () =>
      received.receiveCostChunks([
        {
          id: CostLayerId.from("chunk-layer-3"),
          entryId: CostEntryId.from("transfer-2:0"),
          quantity: Quantity.fromDecimal("1"),
          cost: money("1.00", ARS),
          source: source("movement", "transfer-2"),
          occurredAt: new Date("2026-01-11T10:00:00.000Z"),
          recordedAt: new Date("2026-01-11T10:00:00.000Z"),
        },
      ]),
    (error) => error instanceof DomainError && error.name === "FifoCostStateCurrencyMismatchError",
  );
  assert.throws(
    () => received.receiveCostChunks("bad"),
    (error) => error instanceof DomainError && error.name === "InvalidFifoCostChunksError",
  );
});

test("CostLayer.fromChunk validates chunk values", () => {
  const layer = CostLayer.fromChunk(articleId(), warehouseId(), 7, {
    id: CostLayerId.from("chunk-1"),
    entryId: CostEntryId.from("entry-chunk"),
    quantity: Quantity.fromDecimal("2"),
    cost: money("100.00"),
    source: source(),
    occurredAt: new Date("2026-01-01T10:00:00.000Z"),
    recordedAt: new Date("2026-01-01T10:00:00.000Z"),
  });
  assert.equal(layer.sequence, 7);
  assert.equal(layer.remainingQuantity.toDecimal(), "2");
  assert.equal(layer.remainingCost.equals(money("100.00")), true);
  assert.throws(
    () =>
      CostLayer.fromChunk(articleId(), warehouseId(), 8, {
        id: CostLayerId.from("chunk-2"),
        entryId: CostEntryId.from("entry-chunk-2"),
        quantity: Quantity.fromDecimal("2"),
        cost: money("-1.00"),
        source: source(),
        occurredAt: new Date("2026-01-01T10:00:00.000Z"),
        recordedAt: new Date("2026-01-01T10:00:00.000Z"),
      }),
    (error) => error instanceof DomainError && error.name === "NegativeCostLayerCostError",
  );
});
