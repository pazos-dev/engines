import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { engine, hour, line, scope } from "./support.mjs";

export const output = (id = "out1", extra = {}) => ({
  id,
  kind: "board",
  label: "Placa",
  description: "Placa reparada",
  itemIds: ["i1"],
  plannedDestination: "returned_repaired",
  // Por defecto es el equipo; una salida sin origen no reemplaza nada.
  ...(extra.itemIds?.length === 0 ? {} : { replacesItem: true }),
  ...extra,
});
export const thing = (id = "i1", kind = "item") => ({ kind, id });

/** Motor con los comandos de salidas, cierre, entrega y reapertura. */
export function closing() {
  const e = engine();
  const apis = {
    OutputCommands: core.OutputCommands,
    ClosingCommands: core.ClosingCommands,
    MaterialCommands: core.MaterialCommands,
    ExecutionCommands: core.ExecutionCommands,
  };
  const send = async (api, command, order, extra = {}, who = scope) =>
    (
      await apis[api][command](e.unitOfWork, who, {
        idempotencyKey: e.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        ...extra,
      })
    ).order;
  const addOutput = (order, value) => send("OutputCommands", "addOutput", order, { output: value });
  const plan = (order, target, destination, reason) =>
    send("OutputCommands", "changePlannedDestination", order, { target, destination, reason });
  const dispose = (order, target, destination, reason) =>
    send("OutputCommands", "recordDestination", order, {
      target,
      destination,
      ...(reason === undefined ? {} : { reason }),
    });
  const close = (order, extra) => send("ClosingCommands", "closeOrder", order, extra);
  const handOver = (order, things, receivedBy = "Juan") =>
    send("ClosingCommands", "recordHandover", order, { things, receivedBy });
  const reopen = (order, reason = "falla de nuevo") =>
    send("ClosingCommands", "reopenOrder", order, { reason });
  const reenter = (order, things, broughtBy = "Juan") =>
    send("ClosingCommands", "recordReentry", order, { things, broughtBy });
  const finish = async (order, lineId = "l1") => {
    let next = await e.authorizeIfCustomer(order, lineId);
    next = await e.run("startLine", next, { lineId });
    return send("ExecutionCommands", "recordExecution", next, {
      lineId,
      executionId: `exec-${e.key()}`,
      quantity: qty("1"),
      effectiveAt: hour(1),
    });
  };
  e.authorizeIfCustomer = async (order, lineId) =>
    order.type === "customer" ? e.authorize(order.id, lineId) : e.get(order.id);
  /** Orden de cliente terminada, con su entrada ya con destino. */
  const closable = async (extra = {}) => {
    const order = await finish(await e.open({ lines: [line()], ...extra }));
    return dispose(order, thing(), "returned_repaired");
  };
  const snapshot = async (id) => ({
    order: await e.get(id),
    history: await e.history(id),
    messages: e.messages(),
  });
  const rejects = async (order, operation, name) => {
    const before = await snapshot(order.id);
    await assert.rejects(operation(), (error) => {
      assert.equal(error.name, name, error.message);
      return true;
    });
    assert.deepEqual(await snapshot(order.id), before);
  };
  const published = (topic) =>
    e
      .messages()
      .filter((message) => message.topic === topic)
      .map((message) => message.payload);
  return {
    ...e,
    send,
    addOutput,
    plan,
    dispose,
    close,
    handOver,
    reopen,
    reenter,
    finish,
    closable,
    rejects,
    published,
  };
}
