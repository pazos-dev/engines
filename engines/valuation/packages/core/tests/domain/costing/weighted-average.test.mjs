import test from "node:test";
import assert from "node:assert/strict";
import {
  CostOfSaleRecordId,
  DomainError,
  Quantity,
  SourceReference,
  UnitCost,
  WeightedAverageState,
  WeightedAverageStateError,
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

test("weighted average acceptance vector: 10x100 plus 10x150 is 20 units at 125", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  assert.equal(start.quantity.toDecimal(), "0");
  assert.equal(start.unitCost, undefined);

  const first = start.receive(costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }));
  const second = first.receive(costEntry({ id: "entry-2", quantityText: "10", amount: "1500.00" }));
  assert.equal(second.quantity.toDecimal(), "20");
  assert.equal(second.totalCost.equals(money("2500.00")), true);
  assert.equal(second.unitCost.equals(UnitCost.fromDecimal("125")), true);

  const issued = second.issue(issueRequest("4"));
  assert.equal(issued.record.method, "weighted-average");
  assert.equal(issued.record.quantity.toDecimal(), "4");
  assert.equal(issued.record.cost.equals(money("500.00")), true);
  assert.deepEqual(issued.record.consumedLayers, []);
  assert.equal(issued.state.quantity.toDecimal(), "16");
  assert.equal(issued.state.totalCost.equals(money("2000.00")), true);
  assert.equal(issued.state.unitCost.equals(UnitCost.fromDecimal("125")), true);

  // Margen con precio de venta arbitrario: 4 x 300 = 1200 de ingreso, costo 500, margen 700.
  const revenue = money("1200.00");
  const margin = revenue.subtract(issued.record.cost);
  assert.equal(margin.equals(money("700.00")), true);

  // El estado anterior no se muta.
  assert.equal(second.quantity.toDecimal(), "20");
  assert.equal(second.totalCost.equals(money("2500.00")), true);
  assert.equal(Object.isFrozen(issued.state), true);
  assert.equal(Object.isFrozen(issued.record), true);
});

test("weighted average prorates with HALF_UP and keeps cost plus remaining equal to total", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  const stocked = start.receive(costEntry({ id: "entry-1", quantityText: "3", amount: "100.00" }));
  const issued = stocked.issue(issueRequest("1"));
  // 100.00 * 1 / 3 = 33.333... -> HALF_UP a 33.33; resto 66.67; suma exacta 100.00.
  assert.equal(issued.record.cost.equals(money("33.33")), true);
  assert.equal(issued.state.totalCost.equals(money("66.67")), true);
  assert.equal(issued.record.cost.add(issued.state.totalCost).equals(money("100.00")), true);

  const rest = issued.state.issue(issueRequest("2", "sale-2"));
  assert.equal(rest.record.cost.equals(money("66.67")), true);
  assert.equal(rest.state.quantity.toDecimal(), "0");
  assert.equal(rest.state.totalCost.equals(money("0.00")), true);
  assert.equal(rest.state.unitCost, undefined);
  assert.equal(rest.record.cost.add(rest.state.totalCost).equals(money("66.67")), true);
  assert.equal(issued.record.cost.add(rest.record.cost).equals(money("100.00")), true);

  const full = stocked.issue(issueRequest("3", "sale-full"));
  assert.equal(full.record.cost.equals(money("100.00")), true);
  assert.equal(full.state.totalCost.equals(money("0.00")), true);
});

test("DV2 weighted average rejects quantity above stock and leaves state unchanged", () => {
  const start = WeightedAverageState.create({
    articleId: articleId(),
    warehouseId: warehouseId(),
    totalCost: money("0.00"),
  });
  const stocked = start.receive(
    costEntry({ id: "entry-1", quantityText: "10", amount: "1000.00" }),
  );
  assert.throws(
    () => stocked.issue(issueRequest("10.01")),
    (error) =>
      error instanceof DomainError &&
      error instanceof WeightedAverageStateError &&
      error.name === "InsufficientWeightedAverageQuantityError",
  );
  assert.equal(stocked.quantity.toDecimal(), "10");
  assert.equal(stocked.totalCost.equals(money("1000.00")), true);

  assert.throws(
    () =>
      stocked.receive(
        costEntry({ id: "entry-2", articleId: "article-2", quantityText: "1", amount: "10.00" }),
      ),
    (error) =>
      error instanceof DomainError && error.name === "WeightedAverageStateScopeMismatchError",
  );
  assert.throws(
    () => stocked.issue({ ...issueRequest("1"), quantity: "1" }),
    (error) => error instanceof DomainError && error.name === "InvalidIssueCostRequestError",
  );
  assert.throws(
    () => stocked.issue({ ...issueRequest("1"), id: "sale-bad" }),
    (error) => error instanceof DomainError && error.name === "InvalidIssueCostRequestError",
  );

  const valid = stocked.issue(issueRequest("1"));
  assert.equal(stocked.quantity.toDecimal(), "10");
  assert.equal(valid.state.quantity.toDecimal(), "9");
});
