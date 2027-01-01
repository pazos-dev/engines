import test from "node:test";
import assert from "node:assert/strict";
import { Intake, OrderId } from "@pazos-dev/workorder-core";

import { failure, parity } from "./support/parity.mjs";
import {
  OPENED,
  aggregateStages,
  customer,
  hour,
  open,
  scope,
  snapshot,
} from "./support/environment.mjs";

test("parity: the whole aggregate round-trips at every stage of its life", async () => {
  const stages = await parity(async ({ unitOfWork }) => {
    const intake = Intake.create({
      id: "in1",
      customer,
      receivedAt: OPENED,
      receivedBy: "ana",
    });
    const source = open({
      id: "source",
      lines: [],
      outputs: [
        {
          id: "o-out",
          kind: "board",
          label: "Placa",
          description: "Origen",
          itemIds: ["i1"],
          replacesItem: false,
          plannedDestination: "to_stock",
        },
      ],
    });
    const original = source
      .recordDestination({
        target: { kind: "item", id: "i1" },
        destination: "returned_repaired",
        at: hour(1),
        actorId: "ana",
      })
      .recordDestination({
        target: { kind: "output", id: "o-out" },
        destination: "to_stock",
        at: hour(1),
        actorId: "ana",
      })
      .close({ reason: "sin lineas", at: hour(2), actorId: "ana" });
    await unitOfWork.run(scope, async (tx) => {
      await tx.intakes.insert(intake);
      await tx.orders.insert(original);
    });

    const [first, ...rest] = aggregateStages(original, intake);
    const seen = [];
    const load = () =>
      unitOfWork.runRead(scope, async (tx) => ({
        byId: snapshot(await tx.orders.findById(new OrderId("full"))),
        byNumber: snapshot(await tx.orders.findByNumber(first.number)),
      }));
    // El numero del fixture choca con el de la original: falla en ambos adaptadores.
    seen.push(await failure(unitOfWork.run(scope, (tx) => tx.orders.insert(first))));
    let previous = null;
    for (const stage of [first, ...rest]) {
      const order = renumbered(stage);
      await unitOfWork.run(scope, async (tx) => {
        if (previous === null) assert.equal(await tx.orders.insert(order), true);
        else assert.equal(await tx.orders.update(order, previous.revision), true);
      });
      const loaded = await load();
      assert.deepEqual(loaded.byId, snapshot(order));
      seen.push(loaded.byId);
      previous = order;
    }
    await unitOfWork.run(scope, async (tx) => {
      assert.equal(await tx.orders.insert(previous), false);
      assert.equal(await tx.orders.update(previous, 1), false);
      assert.deepEqual(snapshot(await tx.intakes.findById(intake.id)), snapshot(intake));
      assert.equal(await tx.intakes.insert(intake), false);
    });
    seen.push(
      await failure(
        unitOfWork.run(scope, (tx) =>
          tx.orders.update(renumbered(previous, 2000), previous.revision),
        ),
      ),
    );
    return seen;

    function renumbered(order, number = 1001) {
      return order.constructor.rehydrate(storedForm(order, number));
    }
  });
  assert.equal(stages[0], "OrderNumberTakenError");
  assert.equal(stages.at(-1), "OrderNumberImmutableError");
});

/** La forma guardada que un adaptador entregaria, solo para cambiar el numero del fixture. */
function storedForm(order, number) {
  const quantity = (entry) => ({ ...entry, quantity: entry.quantity.toDecimal() });
  const thing = (entry) => ({
    ...entry,
    id: entry.id.value,
    ...(entry.itemIds === undefined ? {} : { itemIds: entry.itemIds.map((id) => id.value) }),
  });
  return {
    ...order,
    id: order.id.value,
    number,
    intakeId: order.intakeId?.value,
    originalOrderId: order.originalOrderId?.value,
    items: order.items.map(thing),
    outputs: order.outputs.map(thing),
    lines: order.lines.map((entry) => ({
      ...entry,
      id: entry.id.value,
      quantity: entry.quantity.toDecimal(),
      executedQuantity: entry.executedQuantity.toDecimal(),
      itemIds: entry.itemIds.map((id) => id.value),
      materials: entry.materials.map(quantity),
      consumption: entry.consumption.map(quantity),
      unpublishedFacts: entry.unpublishedFacts.map((fact) => ({
        ...quantity(fact),
        id: fact.id.value,
        orderId: fact.orderId.value,
        lineId: fact.lineId.value,
        recordedAt: fact.recordedAt,
      })),
    })),
    openedAt: order.openedAt,
    promisedAt: order.promisedAt,
    deadlineChanges: order.deadlineChanges.map((change) => ({
      ...change,
      previousPromisedAt: change.previousPromisedAt,
      promisedAt: change.promisedAt,
      at: change.at,
    })),
  };
}
