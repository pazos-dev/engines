import assert from "node:assert/strict";
import * as core from "../../dist/index.js";
import { qty } from "../domain/fixtures.mjs";
import { engine, hour, line, scope } from "./support.mjs";

/** Motor con comandos de ejecuciones y materiales, y la orden con l1 en curso. */
export function setup() {
  const e = engine();
  const send = (api, command, order, extra, who = scope) =>
    api[command](e.unitOfWork, who, {
      idempotencyKey: e.key(),
      orderId: order.id,
      expectedRevision: order.revision,
      lineId: "l1",
      ...extra,
    });
  const execute = (order, executionId, quantity, extra = {}, who = scope) =>
    send(
      core.ExecutionCommands,
      "recordExecution",
      order,
      { executionId, quantity: qty(quantity), effectiveAt: hour(1), ...extra },
      who,
    );
  const fact = (order, factId, kind, quantity, extra = {}, who = scope) =>
    send(
      core.MaterialCommands,
      "recordMaterialFact",
      order,
      { factId, kind, materialRef: "m1", unit: "un", quantity: qty(quantity), ...extra },
      who,
    );
  const getExecution = (id, who = scope) =>
    core.ExecutionQueries.getExecution(e.unitOfWork, who, id);
  const executions = (orderId, who = scope) =>
    core.ExecutionQueries.listExecutions(e.unitOfWork, who, orderId);
  const facts = (orderId, who = scope) =>
    core.MaterialQueries.listMaterialFacts(e.unitOfWork, who, orderId);
  const working = async (quantity = "3", extra = {}, who = scope) => {
    let order = await e.open({ lines: [line("l1", { quantity: qty(quantity), ...extra })] }, who);
    order = (
      await core.AuthorizationCommands.authorizeLines(e.unitOfWork, who, {
        idempotencyKey: e.key(),
        orderId: order.id,
        expectedRevision: order.revision,
        decidedBy: "cliente",
        channel: "phone",
        lines: [{ lineId: "l1", revision: 1 }],
      })
    ).order;
    return e.run("startLine", order, { lineId: "l1" }, who);
  };
  const snapshot = async (id) => ({
    order: await e.get(id),
    history: await e.history(id),
    executions: await executions(id),
    facts: await facts(id),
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
  const materialIds = () =>
    published("workorder.material-fact-recorded").map((payload) => payload.factId);
  return {
    ...e,
    execute,
    fact,
    getExecution,
    executions,
    facts,
    working,
    rejects,
    published,
    materialIds,
  };
}
