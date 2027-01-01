import assert from "node:assert/strict";
import { OrderId, WorkOrderCommands, WorkOrderQueries } from "../../dist/index.js";
import { createMemoryWorkOrderStore } from "../../dist/index.js";
import { OPENED, PROMISED, customer, hour, item, line, named } from "../domain/fixtures.mjs";

export { OPENED, PROMISED, customer, hour, item, line, named };
export const scope = { companyId: "c1", actorId: "ana" };
export const other = { companyId: "c2", actorId: "bob" };

/** Arma el motor en memoria con un reloj que el test mueve a mano. */
export function engine() {
  let now = OPENED;
  const clock = { now: () => new Date(now.getTime()) };
  const { unitOfWork } = createMemoryWorkOrderStore({ clock });
  let keys = 0;
  const key = () => `key-${(keys += 1)}`;
  const at = (instant) => {
    now = instant;
  };
  const openInput = (extra = {}) => ({
    idempotencyKey: key(),
    type: "customer",
    customer,
    items: [item()],
    lines: [line("l1", { steps: [{ id: "s1", label: "Probar" }] })],
    promisedAt: PROMISED,
    ...extra,
  });
  const open = async (extra, who = scope) =>
    (await WorkOrderCommands.openOrder(unitOfWork, who, openInput(extra))).order;
  const get = (orderId, who = scope) => WorkOrderQueries.getOrder(unitOfWork, who, orderId);
  const history = (orderId, who = scope) => WorkOrderQueries.history(unitOfWork, who, orderId);
  const run = async (command, order, extra = {}, who = scope) =>
    (
      await WorkOrderCommands[command](unitOfWork, who, {
        idempotencyKey: key(),
        orderId: order.id,
        expectedRevision: order.revision,
        ...extra,
      })
    ).order;
  /** La autorizacion llega en T9.4: hasta entonces se siembra por el puerto de ordenes. */
  const authorize = (orderId, lineId = "l1") =>
    unitOfWork.run(scope, async (tx) => {
      const current = await tx.orders.findById(new OrderId(orderId));
      const next = current.updateLine(lineId, (found) => found.authorize());
      assert.equal(await tx.orders.update(next, current.revision), true);
      return { id: orderId, revision: next.revision };
    });
  return { clock, unitOfWork, key, at, openInput, open, get, history, run, authorize };
}
