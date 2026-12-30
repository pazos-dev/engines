import test from "node:test";
import assert from "node:assert/strict";
import {
  CostLayer,
  CostLayerId,
  CostOfSaleRecordId,
  FifoCostState,
  FifoCostStateError,
  DomainError,
  Quantity,
  SourceReference,
} from "../../../dist/index.js";
import { articleId, costEntry, money, warehouseId } from "../../support/fixtures.mjs";

function issueRequest(quantity, id = "sale-1") {
  return {
    id: CostOfSaleRecordId.from(id),
    source: SourceReference.create({ kind: "movement", referenceId: id }),
    quantity: Quantity.fromDecimal(quantity),
    occurredAt: "2026-01-05T10:00:00.000Z",
    recordedAt: "2026-01-05T10:00:00.000Z",
  };
}

function stockedFifo() {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  return start
    .receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }))
    .receive(costEntry({ id: "entry-2", quantityText: "10", amount: "1500.00" }));
}

test("FIFO receives layers and consumes partial, full and exhausted layers in order", () => {
  const state = stockedFifo();
  assert.equal(state.layers.length, 2);
  assert.equal(state.layers[0].id.value, "entry-1");
  assert.equal(state.layers[0].entryId.value, "entry-1");
  assert.equal(state.layers[0].remainingQuantity.toDecimal(), "10");
  assert.equal(state.layers[0].remainingCost.equals(money("1000.00")), true);
  assert.equal(state.layers[0].sequence, 0);
  assert.equal(state.layers[1].sequence, 1);

  const first = state.issue(issueRequest("4"));
  assert.equal(first.record.method, "fifo");
  assert.equal(first.record.cost.equals(money("400.00")), true);
  assert.equal(first.record.consumedLayers.length, 1);
  assert.equal(first.record.consumedLayers[0].layerId.value, "entry-1");
  assert.equal(first.record.consumedLayers[0].quantity.toDecimal(), "4");
  assert.equal(first.record.consumedLayers[0].cost.equals(money("400.00")), true);
  assert.equal(first.state.layers[0].remainingQuantity.toDecimal(), "6");
  assert.equal(first.state.layers[0].remainingCost.equals(money("600.00")), true);
  assert.equal(first.state.layers[1].remainingQuantity.toDecimal(), "10");
  // Estado previo intacto.
  assert.equal(state.layers[0].remainingQuantity.toDecimal(), "10");
  assert.equal(state.layers[0].remainingCost.equals(money("1000.00")), true);
  assert.equal(Object.isFrozen(first.state.layers), true);
  assert.equal(Object.isFrozen(first.state.layers[0]), true);
  assert.equal(Object.isFrozen(first.record.consumedLayers[0]), true);

  const second = first.state.issue(issueRequest("8", "sale-2"));
  assert.equal(second.record.cost.equals(money("900.00")), true);
  assert.equal(second.record.consumedLayers.length, 2);
  assert.equal(second.record.consumedLayers[0].quantity.toDecimal(), "6");
  assert.equal(second.record.consumedLayers[0].cost.equals(money("600.00")), true);
  assert.equal(second.record.consumedLayers[1].quantity.toDecimal(), "2");
  assert.equal(second.record.consumedLayers[1].cost.equals(money("300.00")), true);
  assert.equal(second.state.layers[0].remainingQuantity.toDecimal(), "0");
  assert.equal(second.state.layers[0].remainingCost.equals(money("0.00")), true);
  assert.equal(second.state.layers[1].remainingQuantity.toDecimal(), "8");
  assert.equal(second.state.layers[1].remainingCost.equals(money("1200.00")), true);
});

test("FIFO allocation never loses a minor unit and exhausted layers release all remaining cost", () => {
  const start = FifoCostState.create({ articleId: articleId(), warehouseId: warehouseId() });
  let state = start.receive(costEntry({ id: "layer-odd", quantityText: "3", amount: "100.00" }));
  const costs = [];
  for (const [id, quantity] of [
    ["sale-1", "1"],
    ["sale-2", "1"],
    ["sale-3", "1"],
  ]) {
    const issued = state.issue(issueRequest(quantity, id));
    costs.push(issued.record.cost);
    state = issued.state;
  }
  assert.equal(costs[0].equals(money("33.33")), true);
  assert.equal(costs[1].equals(money("33.34")), true);
  assert.equal(costs[2].equals(money("33.33")), true);
  assert.equal(costs[0].add(costs[1]).add(costs[2]).equals(money("100.00")), true);
  assert.equal(state.layers[0].remainingQuantity.toDecimal(), "0");
  assert.equal(state.layers[0].remainingCost.equals(money("0.00")), true);

  // Consumir toda la capa de una vez asigna el costo completo sin perder centavos.
  const whole = start
    .receive(costEntry({ id: "entry-whole", quantityText: "3", amount: "10.01" }))
    .issue(issueRequest("3", "sale-whole"));
  assert.equal(whole.record.cost.equals(money("10.01")), true);
  assert.equal(whole.state.layers[0].remainingCost.equals(money("0.00")), true);
});

test("DV2 FIFO rejects insufficient stock, duplicate entries and scope mismatches without changing state", () => {
  const state = stockedFifo();
  assert.throws(
    () => state.issue(issueRequest("20.01", "sale-too-much")),
    (error) =>
      error instanceof DomainError &&
      error instanceof FifoCostStateError &&
      error.name === "InsufficientFifoQuantityError",
  );
  assert.equal(state.layers[0].remainingQuantity.toDecimal(), "10");
  assert.equal(state.layers[1].remainingQuantity.toDecimal(), "10");

  assert.throws(
    () => state.receive(costEntry({ id: "entry-1", quantityText: "1", amount: "5.00" })),
    (error) => error instanceof DomainError && error.name === "DuplicateFifoLayerEntryError",
  );
  assert.throws(
    () => state.receive(costEntry({ id: "entry-3", warehouseId: "warehouse-2", amount: "5.00" })),
    (error) => error instanceof DomainError && error.name === "FifoCostStateScopeMismatchError",
  );
  assert.throws(
    () =>
      CostLayer.create({
        id: CostLayerId.from("layer-bad"),
        entryId: state.layers[0].entryId,
        articleId: state.articleId,
        warehouseId: state.warehouseId,
        source: state.layers[0].source,
        quantity: Quantity.fromDecimal("5"),
        remainingQuantity: Quantity.fromDecimal("1").value,
        remainingCost: money("-1.00"),
        sequence: 0,
        occurredAt: "2026-01-01T00:00:00.000Z",
        recordedAt: "2026-01-01T00:00:00.000Z",
      }),
    (error) => error instanceof DomainError && error.name === "NegativeCostLayerCostError",
  );
});

test("FIFO create rejects unordered or duplicate layer sequences and receive appends after the last sequence", () => {
  const itemId = articleId();
  const whId = warehouseId();
  const entry3 = costEntry({ id: "entry-3", quantityText: "1", amount: "10.00" });
  const entry4 = costEntry({ id: "entry-4", quantityText: "1", amount: "20.00" });
  const layer3 = CostLayer.fromEntry(entry3, CostLayerId.from("layer-3"), 3);
  const layer4 = CostLayer.fromEntry(entry4, CostLayerId.from("layer-4"), 4);
  const duplicateSequence = CostLayer.fromEntry(
    costEntry({ id: "entry-dup", quantityText: "1", amount: "30.00" }),
    CostLayerId.from("layer-dup"),
    4,
  );

  assert.throws(
    () => FifoCostState.create({ articleId: itemId, warehouseId: whId, layers: [layer4, layer3] }),
    (error) =>
      error instanceof DomainError &&
      error instanceof FifoCostStateError &&
      error.name === "UnorderedFifoCostLayersError",
  );
  assert.throws(
    () =>
      FifoCostState.create({
        articleId: itemId,
        warehouseId: whId,
        layers: [layer3, layer4, duplicateSequence],
      }),
    (error) =>
      error instanceof DomainError &&
      error instanceof FifoCostStateError &&
      error.name === "UnorderedFifoCostLayersError",
  );

  const state = FifoCostState.create({
    articleId: itemId,
    warehouseId: whId,
    layers: [layer3, layer4],
  });
  assert.equal(state.layers[0].sequence, 3);
  assert.equal(state.layers[1].sequence, 4);
  const received = state.receive(costEntry({ id: "entry-5", quantityText: "1", amount: "40.00" }));
  assert.equal(received.layers.length, 3);
  assert.equal(received.layers[2].sequence, 5);
  assert.equal(state.layers.length, 2);
});
