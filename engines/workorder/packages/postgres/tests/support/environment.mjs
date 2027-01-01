import {
  Authorization,
  MaterialFact,
  WorkOrderCommands,
  createMemoryWorkOrderStore,
} from "@pazos-dev/workorder-core";

import { PgSession, WorkOrderDb } from "../../dist/index.js";
import {
  OPENED,
  PROMISED,
  customer,
  hour,
  item,
  line,
  open,
  qty,
} from "../../../core/tests/domain/fixtures.mjs";

export { OPENED, PROMISED, customer, hour, item, line, open, qty };
export const scope = { companyId: "c1", actorId: "ana" };
export const other = { companyId: "c2", actorId: "bob" };

/** Motor con reloj movido a mano e ids deterministas, iguales en memoria y en PostgreSQL. */
function environment(build) {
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
  let ids = 0;
  let keys = 0;
  const { unitOfWork, listOutboxMessages } = build({
    clock: { now: read },
    idGenerator: { newId: () => `id-${(ids += 1)}` },
  });
  const key = () => `key-${(keys += 1)}`;
  const at = (instant) => {
    now = instant;
  };
  const openInput = (extra = {}) => ({
    idempotencyKey: key(),
    type: "customer",
    customer,
    items: [item("i1")],
    lines: [line("l1", { steps: [{ id: "s1", label: "Probar" }] })],
    promisedAt: PROMISED,
    ...extra,
  });
  const openOrder = async (extra, who = scope) =>
    (await WorkOrderCommands.openOrder(unitOfWork, who, openInput(extra))).order;
  const run = async (command, order, extra = {}, who = scope) =>
    (
      await WorkOrderCommands[command](unitOfWork, who, {
        idempotencyKey: key(),
        orderId: order.id,
        expectedRevision: order.revision,
        ...extra,
      })
    ).order;
  const messages = async (who = scope) => listOutboxMessages(who);
  return { unitOfWork, key, at, openInput, open: openOrder, run, messages, tick };
}

export const memoryEnvironment = () =>
  environment((options) => createMemoryWorkOrderStore(options));

export const postgresEnvironment = (pool) =>
  environment((options) => {
    const db = WorkOrderDb.fromSession(new PgSession(pool), options);
    return { unitOfWork: db.unitOfWork, listOutboxMessages: (who) => db.listOutboxMessages(who) };
  });

const INSTANT_GETTERS = [
  "openedAt",
  "promisedAt",
  "previousPromisedAt",
  "at",
  "recordedAt",
  "receivedAt",
];

/** Todo el estado observable de un objeto de dominio, incluidos los instantes privados. */
export function snapshot(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(snapshot);
  if (typeof value !== "object" || value === null) return value;
  if (typeof value.toDecimal === "function") return { decimal: value.toDecimal() };
  const prototype = Object.getPrototypeOf(value);
  const getters = INSTANT_GETTERS.filter(
    (name) => Object.getOwnPropertyDescriptor(prototype, name)?.get,
  );
  return Object.fromEntries(
    [...Object.keys(value), ...getters].map((name) => [name, snapshot(value[name])]),
  );
}

const fact = (id, lineId, kind, quantity, extra = {}) =>
  MaterialFact.create({
    id,
    orderId: "full",
    lineId,
    kind,
    materialRef: "flux",
    quantity: qty(quantity),
    unit: "ml",
    actorId: "tec",
    recordedAt: hour(3),
    ...extra,
  });

/**
 * Estados sucesivos de un agregado que usa todo lo que core sabe representar; cada paso se guarda
 * sobre el anterior.
 */
export function aggregateStages(original, intake) {
  const first = open({
    id: "full",
    intake,
    original,
    description: "Equipo completo",
    place: "Taller",
    items: [
      {
        ...item("i1"),
        identifiers: [{ type: "serial", value: "SN-1" }],
        attributes: { color: "negro", marca: "Acme" },
        origin: { orderId: original.id.value, outputId: "o-out" },
      },
      item("i2", "scrap"),
    ],
    lines: [
      line("l1", {
        quantity: qty("2.50"),
        itemIds: ["i1"],
        service: {
          serviceId: "srv",
          variantId: "v1",
          snapshot: { name: "Cambio", variantName: "X", estimatedMinutes: 30 },
        },
        steps: [{ id: "s1", label: "Probar", done: true }],
        assignees: ["tec", "tec-2"],
        materials: [{ materialRef: "flux", quantity: qty("1.000"), unit: "ml" }],
      }),
      line("l2"),
      line("l3"),
    ],
    outputs: [
      {
        id: "out1",
        kind: "board",
        label: "Placa",
        description: "Reparada",
        identifiers: [{ type: "serial", value: "SN-2" }],
        attributes: { grado: "A" },
        itemIds: ["i1"],
        replacesItem: false,
        plannedDestination: "to_stock",
      },
    ],
  });
  const approval = Authorization.decide({
    id: "a1",
    orderId: "full",
    decision: "approved",
    decidedBy: "cliente",
    channel: "phone",
    lines: [
      { lineId: "l1", revision: 1 },
      { lineId: "l3", revision: 1 },
    ],
    at: hour(1),
    actorId: "ana",
  });
  const working = first
    .applyDecision(approval)
    .updateLine("l1", (entry) => entry.start())
    .updateLine("l1", (entry) => entry.execute(qty("0.75")))
    .recordMaterial("l1", fact("f1", "l1", "used", "1.50"))
    .recordMaterial(
      "l1",
      fact("f2", "l1", "returned", "1.5", {
        reversesFactId: "f1",
        origin: { orderId: "o", outputId: "p" },
      }),
    )
    .updateLine("l1", (entry) => entry.hold("sin repuesto", hour(1)))
    .updateLine("l1", (entry) => entry.resume(hour(2)))
    .updateLine("l1", (entry) => entry.hold("otra espera", hour(3)))
    .reschedule({ promisedAt: hour(200), reason: "repuesto", at: hour(4), actorId: "ana" })
    .updateLine("l2", (entry) => entry.cancel("no va", hour(4)));
  const finished = working
    .updateLine("l1", (entry) => entry.resume(hour(5)))
    .updateLine("l1", (entry) => entry.execute(qty("1.75")))
    .updateLine("l3", (entry) => entry.cancel("tampoco", hour(5)));
  const released = finished.releaseMaterialFacts().order;
  const destination = (order, id, kind, type, reason) =>
    order.recordDestination({
      target: { kind: type, id },
      destination: kind,
      ...(reason === undefined ? {} : { reason }),
      at: hour(6),
      actorId: "ana",
    });
  const disposed = destination(
    destination(
      destination(released, "i1", "returned_repaired", "item", "parcial"),
      "i2",
      "scrap",
      "item",
      "roto",
    ),
    "out1",
    "to_stock",
    "output",
    "parcial",
  );
  const closed = disposed.close({ at: hour(7), actorId: "ana", reason: "terminado" });
  const delivered = closed.handOver({
    id: "h1",
    things: [{ kind: "item", id: "i1" }],
    receivedBy: "Juan",
    at: hour(8),
    actorId: "ana",
  });
  const reopened = delivered.reopen({ reason: "volvio", at: hour(9), actorId: "bob" });
  const extended = reopened
    .addLine(line("l4"))
    .changePlannedDestination({
      target: { kind: "item", id: "i2" },
      destination: "turned_into_parts",
      reason: "sirve",
    })
    .updateLine("l1", (entry) =>
      entry.changeScope({ quantity: qty("3"), service: null }, hour(10), { reopened: true }),
    );
  return [first, working, finished, released, disposed, closed, delivered, reopened, extended];
}
