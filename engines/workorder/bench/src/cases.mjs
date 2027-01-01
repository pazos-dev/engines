// Operaciones tipicas por la API publica y la contencion de escritores concurrentes.
import {
  ClosingCommands,
  NoteCommands,
  TimeCommands,
  WorkOrderCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { latencies, timed } from "./measure.mjs";
import { scope } from "./orders.mjs";

const DAY = 86_400_000;

export const CASE_NAMES = Object.freeze([
  "getOrder",
  "listOrders (20)",
  "assignLine (one line)",
  "reschedule (header)",
  "addNote",
  "startTimer",
  "closeOrder",
]);

/** Cada caso recorre las ordenes abiertas en ronda; `revisions` recuerda la revision de cada una. */
export function orderCases(unitOfWork, { lineCount, open, runId, closableRevision }) {
  const revisions = new Map();
  const key = () => `${runId}-${(keys += 1)}`;
  let keys = 0;
  const target = (index) => `open-${(index % open) + 1}`;
  const middle = `l${Math.ceil(lineCount / 2)}`;

  const change = async (orderId, command, extra) => {
    const result = await command(unitOfWork, scope, {
      idempotencyKey: key(),
      orderId,
      expectedRevision: revisions.get(orderId) ?? 1,
      ...extra,
    });
    revisions.set(orderId, result.order.revision);
  };

  return [
    ["getOrder", (index) => WorkOrderQueries.getOrder(unitOfWork, scope, target(index))],
    ["listOrders (20)", () => WorkOrderQueries.listOrders(unitOfWork, scope, {}, { limit: 20 })],
    [
      "assignLine (one line)",
      (index) =>
        change(target(index), WorkOrderCommands.assignLine, {
          lineId: middle,
          assignees: [`tec-${index + 2}`],
        }),
    ],
    [
      "reschedule (header)",
      (index) =>
        change(target(index), WorkOrderCommands.reschedule, {
          promisedAt: new Date(Date.now() + (8 + index) * DAY),
          reason: "repuesto demorado",
        }),
    ],
    [
      "addNote",
      (index) =>
        NoteCommands.addNote(unitOfWork, scope, {
          idempotencyKey: key(),
          orderId: target(index),
          kind: "note",
          text: "Cliente avisado del estado del trabajo.",
        }),
    ],
    [
      "startTimer",
      (index) =>
        TimeCommands.startTimer(unitOfWork, scope, {
          idempotencyKey: key(),
          orderId: target(index),
          lineId: middle,
          technicianId: `tec-${index}`,
        }),
    ],
    [
      "closeOrder",
      (index) => {
        const orderId = `done-${index + 1}`;
        revisions.set(orderId, closableRevision);
        return change(orderId, ClosingCommands.closeOrder, { reason: "trabajo terminado" });
      },
    ],
  ];
}

/**
 * `writers` escritores asignan una linea en paralelo, todos sobre `open-1` o cada uno sobre su
 * orden. Con revision vencida releen la orden y reintentan: la latencia es hasta confirmar.
 */
export async function contention(unitOfWork, { writers, sameOrder, operations, lineCount, runId }) {
  const durations = [];
  let conflicts = 0;
  let next = 0;
  const revisionOf = async (orderId) =>
    (await WorkOrderQueries.getOrder(unitOfWork, scope, orderId)).revision;

  const writer = async (worker) => {
    const orderId = sameOrder ? "open-1" : `open-${worker + 1}`;
    const lineId = `l${(worker % lineCount) + 1}`;
    let revision = await revisionOf(orderId);
    const write = async (operation) => {
      for (;;) {
        try {
          const result = await WorkOrderCommands.assignLine(unitOfWork, scope, {
            idempotencyKey: `${runId}-${worker}-${operation}-${revision}`,
            orderId,
            expectedRevision: revision,
            lineId,
            assignees: [`tec-${runId}-${operation}`],
          });
          revision = result.order.revision;
          return;
        } catch (error) {
          if (error.name !== "StaleOrderRevisionError") throw error;
          conflicts += 1;
          revision = await revisionOf(orderId);
        }
      }
    };
    while (next < operations) {
      const operation = (next += 1);
      durations.push((await timed(() => write(operation))).ms);
    }
  };

  const { ms } = await timed(() =>
    Promise.all(Array.from({ length: writers }, (_, worker) => writer(worker))),
  );
  return { ...latencies(durations, ms), conflictsPerOp: conflicts / operations };
}
