import test from "node:test";
import assert from "node:assert/strict";
import {
  AuthorizationCommands,
  AuthorizationQueries,
  ClosingCommands,
  ExecutionCommands,
  ExecutionQueries,
  MaterialCommands,
  MaterialQueries,
  OutputCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { failure, parity } from "./support/parity.mjs";
import { hour, item, line, other, qty, scope } from "./support/environment.mjs";

/** Comandos sobre una orden con su revision; devuelve el resultado completo. */
function driver(env) {
  const send = (api, command, order, extra, who = scope) =>
    api[command](env.unitOfWork, who, {
      idempotencyKey: env.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      ...extra,
    });
  const apply = async (...args) => (await send(...args)).order;
  const authorize = (order, lineId, revision = 1) =>
    apply(AuthorizationCommands, "authorizeLines", order, {
      decidedBy: "cliente",
      channel: "phone",
      quoteRef: "q-1",
      lines: [{ lineId, revision }],
    });
  const execution = (order, lineId, executionId, quantity) =>
    send(ExecutionCommands, "recordExecution", order, {
      lineId,
      executionId,
      quantity: qty(quantity),
      effectiveAt: hour(1),
    });
  const material = (order, lineId, factId, kind, quantity, extra = {}) =>
    send(MaterialCommands, "recordMaterialFact", order, {
      lineId,
      factId,
      kind,
      materialRef: "flux",
      unit: "ml",
      quantity: qty(quantity),
      ...extra,
    });
  const dispose = (order, kind, id, destination, reason) =>
    apply(OutputCommands, "recordDestination", order, {
      target: { kind, id },
      destination,
      ...(reason === undefined ? {} : { reason }),
    });
  const close = (order, extra = {}) => apply(ClosingCommands, "closeOrder", order, extra);
  return { send, apply, authorize, execution, material, dispose, close };
}

test("parity: the full lifecycle from opening to rework and an internal order", async () => {
  const observed = await parity(async (env) => {
    const { unitOfWork, run, at } = env;
    const d = driver(env);
    const results = [];

    let order = await env.open({
      items: [item("i1"), item("i2", "scrap")],
      lines: [
        line("l1", {
          quantity: qty("2.50"),
          itemIds: ["i1"],
          materials: [{ materialRef: "flux", quantity: qty("1.000"), unit: "ml" }],
        }),
        line("l2", { itemIds: ["i2"] }),
      ],
    });
    at(hour(1));
    order = await d.authorize(order, "l1");
    order = await d.apply(AuthorizationCommands, "rejectLines", order, {
      decidedBy: "cliente",
      channel: "phone",
      reason: "muy caro",
      lines: [{ lineId: "l2", revision: 1 }],
    });
    order = await run("startLine", order, { lineId: "l1" });
    order = (await d.material(order, "l1", "f1", "used", "1.50")).order;
    const partial = await d.execution(order, "l1", "e1", "1.00");
    order = partial.order;
    results.push(partial);
    // El cambio de alcance vuelve la linea a pendiente y exige autorizar la revision nueva.
    order = await run("changeLineScope", order, {
      lineId: "l1",
      scope: { quantity: qty("3") },
    });
    order = await d.authorize(order, "l1", 2);
    order = await run("startLine", order, { lineId: "l1" });
    at(hour(2));
    const completed = await d.execution(order, "l1", "e2", "2");
    order = completed.order;
    const returned = await d.material(order, "l1", "f2", "returned", "0.5", {
      reversesFactId: "f1",
    });
    order = returned.order;
    results.push(completed, returned);
    // Identidad permanente: mismos datos repiten, datos distintos son conflicto.
    results.push(await d.execution(order, "l1", "e2", "2"));
    results.push(await failure(d.execution(order, "l1", "e2", "1")));
    results.push(await d.material(order, "l1", "f2", "returned", "0.50", { reversesFactId: "f1" }));
    const reversal = (id, quantity) =>
      d.material(order, "l1", id, "rejected", quantity, { reversesFactId: "f1" });
    results.push(await failure(reversal("f3", "1.01")));
    results.push(await failure(d.material(order, "l1", "f3", "returned", "1")));
    const rejected = await reversal("f3", "1");
    order = rejected.order;
    results.push(rejected);
    results.push(await failure(d.material(order, "l1", "f2", "used", "0.5")));

    order = await d.apply(OutputCommands, "addOutput", order, {
      output: {
        id: "out1",
        kind: "board",
        label: "Placa",
        description: "Recuperada",
        identifiers: [{ type: "serial", value: "SN-9" }],
        attributes: { grado: "A" },
        itemIds: ["i2"],
        replacesItem: false,
        plannedDestination: "to_stock",
      },
    });
    order = await d.dispose(order, "item", "i1", "returned_repaired");
    order = await d.dispose(order, "item", "i2", "scrap", "rechazada");
    order = await d.dispose(order, "output", "out1", "to_stock", "parte recuperada");
    at(hour(3));
    order = await d.close(order, { reason: "terminado" });
    order = await d.apply(ClosingCommands, "recordHandover", order, {
      things: [{ kind: "item", id: "i1" }],
      receivedBy: "Juan",
    });
    results.push(order);
    at(hour(4));
    order = await d.apply(ClosingCommands, "reopenOrder", order, { reason: "volvio" });
    order = await d.apply(ClosingCommands, "recordReentry", order, {
      things: [{ kind: "item", id: "i1" }],
      broughtBy: "Juan",
    });
    order = await run("addLine", order, { line: line("l3", { itemIds: ["i1"] }) });
    order = await d.authorize(order, "l3");
    order = await run("startLine", order, { lineId: "l3" });
    order = (await d.execution(order, "l3", "e3", "1")).order;
    order = await d.close(order);
    results.push(order);

    const rework = await env.open({
      originalOrderId: order.id,
      items: [{ ...item("i1"), origin: { orderId: order.id, outputId: "out1" } }],
    });
    results.push(rework);

    let internal = await env.open({
      type: "internal",
      customer: undefined,
      items: [item("i9", "scrap")],
      lines: [line("l1", { itemIds: ["i9"] })],
    });
    internal = await run("addLine", internal, { line: line("l2", { itemIds: ["i9"] }) });
    internal = await run("startLine", internal, { lineId: "l1" });
    const origin = { orderId: order.id, outputId: "out1" };
    internal = (await d.material(internal, "l1", "f9", "used", "1", { origin })).order;
    internal = (await d.execution(internal, "l1", "e9", "1")).order;
    internal = await run("cancelLine", internal, { lineId: "l2", reason: "no hace falta" });
    internal = await d.dispose(internal, "item", "i9", "scrap", "sin uso");
    internal = await d.close(internal);
    results.push(internal);
    results.push(
      await failure(
        d.material(internal, "l1", "f10", "used", "1", {
          origin: { orderId: order.id, outputId: "nope" },
        }),
      ),
    );

    for (const id of [order.id, rework.id, internal.id]) {
      results.push(await WorkOrderQueries.getOrder(unitOfWork, scope, id));
      results.push(await WorkOrderQueries.history(unitOfWork, scope, id));
      results.push(await AuthorizationQueries.listAuthorizations(unitOfWork, scope, id));
      results.push(await ExecutionQueries.listExecutions(unitOfWork, scope, id));
      results.push(await MaterialQueries.listMaterialFacts(unitOfWork, scope, id));
    }
    results.push(await ExecutionQueries.getExecution(unitOfWork, scope, "e2"));
    results.push(await ExecutionQueries.getExecution(unitOfWork, scope, "missing"));
    results.push(await ExecutionQueries.getExecution(unitOfWork, other, "e2"));
    results.push(await AuthorizationQueries.listAuthorizations(unitOfWork, other, order.id));
    results.push(await env.messages());
    results.push(await env.messages(other));
    return results;
  });
  const messages = observed.at(-2);
  assert.deepEqual([...new Set(messages.map((message) => message.topic))].toSorted(), [
    "workorder.execution-recorded",
    "workorder.material-fact-recorded",
    "workorder.order-closed",
    "workorder.order-handed-over",
    "workorder.output-to-stock",
  ]);
  // Reabrir y volver a cerrar no publica de nuevo la salida a stock.
  assert.equal(messages.filter((m) => m.topic === "workorder.output-to-stock").length, 1);
});
