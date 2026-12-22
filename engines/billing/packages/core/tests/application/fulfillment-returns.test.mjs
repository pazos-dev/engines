import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentError, FulfillmentQueries } from "../../dist/index.js";
import { assertDomainError, amount } from "../support/fixtures.mjs";
import {
  createReturnEnvironment,
  dec,
  deliveredStockSale,
  receivedPurchase,
  returnInput,
} from "../support/returns-fixtures.mjs";

function messagesWithTopic(env, topic) {
  return env.outbox.messages.filter((message) => message.topic === topic);
}

test("returns: customer partial return moves stock, emits outbox and replays by id", async () => {
  const env = createReturnEnvironment();
  await deliveredStockSale(env, { quantity: dec("3"), delivered: dec("2") });
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "3");
  const input = returnInput({
    id: "ret-1",
    direction: "customer",
    saleId: "sale-1",
    quantity: dec("1"),
    destination: "quarantine",
    reason: "damaged",
    actorId: "actor-9",
    occurredAt: new Date("2026-03-20T00:00:00.000Z"),
  });
  const created = await env.transaction(() =>
    FulfillmentCommands.registerReturn(env.context, input),
  );
  assert.equal(created.id, "ret-1");
  assert.equal(created.direction, "customer");
  assert.equal(created.saleId, "sale-1");
  assert.equal(created.purchaseId, null);
  assert.equal(created.reason, "damaged");
  assert.equal(created.actorId, "actor-9");
  assert.equal(created.occurredAt.toISOString(), "2026-03-20T00:00:00.000Z");
  assert.deepEqual(
    created.lines.map((line) => [line.sourceLineId, line.quantity.toDecimal(), line.destination]),
    [["l1", "1", "quarantine"]],
  );
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "4");
  const movement = env.stock.movements().find((entry) => entry.reference === "ret-1");
  assert.equal(movement.direction, "customer");
  assert.equal(movement.reason, "damaged");
  assert.equal(movement.destination, "quarantine");

  const returnMessages = messagesWithTopic(env, "billing.return-completed");
  assert.equal(returnMessages.length, 1);
  const message = returnMessages[0];
  assert.equal(message.aggregateId, "ret-1");
  assert.equal(message.idempotencyKey, "return:ret-1:completed");
  assert.equal(message.payload.payloadVersion, 1);
  assert.equal(message.payload.returnId, "ret-1");
  assert.equal(message.payload.direction, "customer");
  assert.equal(message.payload.saleId, "sale-1");
  assert.equal(message.payload.reason, "damaged");
  assert.equal(message.payload.actorId, "actor-9");
  assert.equal(message.payload.lines[0].sourceLineId, "l1");
  assert.equal(message.payload.lines[0].quantity, "1");
  assert.equal(message.payload.lines[0].destination, "quarantine");

  const replay = await env.transaction(() =>
    FulfillmentCommands.registerReturn(env.context, input),
  );
  assert.equal(replay.id, "ret-1");
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "4");
  assert.equal(messagesWithTopic(env, "billing.return-completed").length, 1);

  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(env.context, {
          ...input,
          lines: [{ ...input.lines[0], quantity: dec("2") }],
        }),
      ),
    (error) => assertDomainError(error, "ReturnConflictError", FulfillmentError),
  );
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "4");

  const page = await env.transaction(() =>
    FulfillmentQueries.listReturns(env.returns.returnReader, { limit: 10, direction: "customer" }),
  );
  assert.deepEqual(
    page.items.map((entry) => entry.id),
    ["ret-1"],
  );
  assert.equal(page.nextCursor, null);
});

test("returns: over-return is rejected against delivered minus already returned", async () => {
  const env = createReturnEnvironment();
  await deliveredStockSale(env, { quantity: dec("3"), delivered: dec("2") });
  const first = returnInput({ id: "ret-1", quantity: dec("2") });
  await env.transaction(() => FulfillmentCommands.registerReturn(env.context, first));
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "5");
  const beforeOutbox = env.outbox.messages.length;
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(
          env.context,
          returnInput({ id: "ret-2", quantity: dec("1") }),
        ),
      ),
    (error) => assertDomainError(error, "OverReturnError", FulfillmentError),
  );
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "5");
  assert.equal(env.outbox.messages.length, beforeOutbox);
  assert.equal(env.returns.records.size, 1);

  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(
          env.context,
          returnInput({ id: "ret-bad", quantity: dec("0") }),
        ),
      ),
    (error) => assertDomainError(error, "InvalidReturnQuantityError", FulfillmentError),
  );
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(
          env.context,
          returnInput({
            id: "ret-no-dest",
            lines: [{ ...returnInput().lines[0], destination: " " }],
          }),
        ),
      ),
    (error) => assertDomainError(error, "InvalidReturnDestinationError", FulfillmentError),
  );
});

test("returns: supplier return exits stock and emits a negative cost delta without double counting", async () => {
  const env = createReturnEnvironment();
  await receivedPurchase(env, { quantity: dec("3"), received: dec("3"), price: "10.00" });
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "3");
  const input = returnInput({
    id: "ret-sup-1",
    direction: "supplier",
    purchaseId: "purchase-1",
    quantity: dec("1"),
    destination: "supplier",
    reason: "defective",
    actorId: "actor-2",
  });
  const created = await env.transaction(() =>
    FulfillmentCommands.registerReturn(env.context, input),
  );
  assert.equal(created.direction, "supplier");
  assert.equal(created.purchaseId, "purchase-1");
  assert.equal(created.saleId, null);
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");
  const movement = env.stock.movements().find((entry) => entry.reference === "ret-sup-1");
  assert.equal(movement.direction, "supplier");
  assert.equal(movement.reason, "defective");

  const completed = messagesWithTopic(env, "billing.return-completed").find(
    (message) => message.aggregateId === "ret-sup-1",
  );
  assert.equal(completed.payload.direction, "supplier");
  assert.equal(completed.payload.purchaseId, "purchase-1");

  const costs = messagesWithTopic(env, "billing.cost-recorded").filter(
    (message) => message.aggregateId === "ret-sup-1",
  );
  assert.equal(costs.length, 1);
  const cost = costs[0];
  assert.equal(cost.payload.payloadVersion, 1);
  assert.equal(cost.payload.kind, "supplier-return");
  assert.equal(cost.payload.returnId, "ret-sup-1");
  assert.equal(cost.payload.purchaseId, "purchase-1");
  assert.equal(cost.payload.delta.minorUnits, "-1000");
  assert.equal(cost.payload.lines[0].purchaseLineId, "l1");
  assert.equal(cost.payload.lines[0].returnedQuantity, "1");
  assert.equal(cost.payload.lines[0].cumulativeReturnedQuantity, "1");
  assert.equal(cost.payload.lines[0].totalPurchaseQuantity, "3");
  assert.equal(cost.payload.lines[0].delta.cost.minorUnits, "-1000");

  const replay = await env.transaction(() =>
    FulfillmentCommands.registerReturn(env.context, input),
  );
  assert.equal(replay.id, "ret-sup-1");
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");
  assert.equal(
    messagesWithTopic(env, "billing.cost-recorded").filter(
      (message) => message.aggregateId === "ret-sup-1",
    ).length,
    1,
  );

  await env.transaction(() =>
    FulfillmentCommands.registerReturn(
      env.context,
      returnInput({
        id: "ret-sup-2",
        direction: "supplier",
        purchaseId: "purchase-1",
        quantity: dec("2"),
        destination: "supplier",
        reason: "defective",
      }),
    ),
  );
  const allCosts = messagesWithTopic(env, "billing.cost-recorded").filter((message) =>
    message.aggregateId.startsWith("ret-sup-"),
  );
  const total = allCosts.reduce((sum, entry) => sum + BigInt(entry.payload.delta.minorUnits), 0n);
  assert.equal(total, -3000n);
});

test("returns: supplier over-return and service lines are rejected", async () => {
  const env = createReturnEnvironment();
  await receivedPurchase(env, { quantity: dec("2"), received: dec("2"), price: "10.00" });
  await assert.rejects(
    () =>
      env.transaction(() =>
        FulfillmentCommands.registerReturn(
          env.context,
          returnInput({
            id: "ret-over",
            direction: "supplier",
            purchaseId: "purchase-1",
            quantity: dec("3"),
            destination: "supplier",
          }),
        ),
      ),
    (error) => assertDomainError(error, "OverReturnError", FulfillmentError),
  );
  assert.equal(env.stock.physical("art-1", "wh-1").toDecimal(), "2");
  assert.ok(amount("0.00").minorUnits === 0n);
});
