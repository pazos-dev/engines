import { AuthorizationCommands, WorkOrderCommands, WorkOrderQueries } from "../../dist/index.js";
import { createMemoryWorkOrderStore } from "../../dist/index.js";
import { OPENED, PROMISED, customer, hour, item, line, named } from "../domain/fixtures.mjs";

export { OPENED, PROMISED, customer, hour, item, line, named };
export const scope = { companyId: "c1", actorId: "ana" };
export const other = { companyId: "c2", actorId: "bob" };

/** Arma el motor en memoria con un reloj que el test mueve a mano. */
export function engine() {
  let now = OPENED;
  let step = 0;
  /** Cada lectura del reloj avanza un milisegundo: distingue instantes leidos aparte. */
  const tick = () => {
    step = 1;
  };
  const read = () => {
    const value = new Date(now.getTime());
    now = new Date(now.getTime() + step);
    return value;
  };
  const clock = { now: read };
  const store = createMemoryWorkOrderStore({ clock });
  const { unitOfWork } = store;
  const messages = (who = scope) => store.listOutboxMessages(who);
  let keys = 0;
  const key = () => `key-${(keys += 1)}`;
  const at = (instant) => {
    now = instant;
  };
  const openInput = (extra = {}) => ({
    idempotencyKey: key(),
    type: "customer",
    customer,
    items: [item("i1", extra.type === "internal" ? "scrap" : "returned_repaired")],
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
  const authorize = async (orderId, lineId = "l1") => {
    const order = await get(orderId);
    const { revision } = order.lines.find((entry) => entry.id === lineId);
    return (
      await AuthorizationCommands.authorizeLines(unitOfWork, scope, {
        idempotencyKey: key(),
        orderId,
        expectedRevision: order.revision,
        decidedBy: "cliente",
        channel: "phone",
        lines: [{ lineId, revision }],
      })
    ).order;
  };
  return {
    clock,
    unitOfWork,
    messages,
    key,
    at,
    openInput,
    open,
    get,
    history,
    run,
    authorize,
    tick,
  };
}
