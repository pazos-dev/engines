import { OrderError, OrderId, TimeEntry, TimeEntryError, TimeEntryId } from "../../domain/index.js";
import type { CompanyScope, WorkOrder } from "../../domain/index.js";
import { runCommand } from "../orders/command-support.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import { capture } from "./capture.js";
import type {
  AddManualTimeInput,
  CorrectTimeInput,
  StartTimerInput,
  TimeChangeResult,
  TimeEntryChangeInput,
  TimeEntryDto,
} from "./dto.js";
import { timeEntryToDto } from "./mappers.js";

/**
 * Cronometros y cargas manuales (S26). No son cambios de la orden: no piden su revision, pero cada
 * comando la bloquea, asi se serializa con el cierre y con los cambios de linea.
 */
export class TimeCommands {
  private constructor() {}

  /** Exige la orden abierta, la linea ni done ni cancelled y sus entradas en el taller. */
  static startTimer(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: StartTimerInput,
  ): Promise<TimeChangeResult> {
    input = capture.startTimer(input);
    const { orderId, lineId, technicianId } = input;
    return create(
      unitOfWork,
      scope,
      "start-timer",
      input.idempotencyKey,
      { orderId, lineId, technicianId },
      (order, id, actorId, at) => {
        requireTimeable(order, lineId);
        return TimeEntry.start({ id, orderId, lineId, technicianId, actorId, at });
      },
    );
  }

  /** Carga tiempo ya trabajado en cualquier linea de una orden abierta. */
  static addManualTime(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AddManualTimeInput,
  ): Promise<TimeChangeResult> {
    input = capture.addManualTime(input);
    const { orderId, lineId, technicianId, from, to } = input;
    return create(
      unitOfWork,
      scope,
      "add-manual-time",
      input.idempotencyKey,
      { orderId, lineId, technicianId, from, to },
      (order, id, actorId, at) => {
        order.line(lineId);
        return TimeEntry.manual({ id, orderId, lineId, technicianId, from, to, actorId, at });
      },
    );
  }

  static pauseTimer(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: TimeEntryChangeInput,
  ): Promise<TimeChangeResult> {
    input = capture.timeEntry(input);
    return change(unitOfWork, scope, "pause-timer", input, {}, (entry, _order, _actorId, at) =>
      entry.pause(at),
    );
  }

  static resumeTimer(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: TimeEntryChangeInput,
  ): Promise<TimeChangeResult> {
    input = capture.timeEntry(input);
    return change(unitOfWork, scope, "resume-timer", input, {}, (entry, order, _actorId, at) => {
      const next = entry.resume(at);
      requireTimeable(order, entry.lineId.value);
      return next;
    });
  }

  static stopTimer(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: TimeEntryChangeInput,
  ): Promise<TimeChangeResult> {
    input = capture.timeEntry(input);
    return change(unitOfWork, scope, "stop-timer", input, {}, (entry, _order, _actorId, at) =>
      entry.stop(at),
    );
  }

  /** Ajuste auditado de una carga cortada; vale tambien con la orden cerrada. */
  static correctTime(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CorrectTimeInput,
  ): Promise<TimeChangeResult> {
    input = capture.correctTime(input);
    const { periods, reason } = input;
    return change(
      unitOfWork,
      scope,
      "correct-time",
      input,
      { periods, reason },
      (entry, _order, actorId, at) => entry.correct({ periods, reason, actorId, at }),
    );
  }
}

function requireTimeable(order: WorkOrder, lineId: string): void {
  const { status } = order.line(lineId);
  if (status === "done" || status === "cancelled") throw TimeEntryError.lineNotTimeable();
  order.requireInShop(lineId);
}

async function lockOrder(tx: WorkOrderTransaction, orderId: string): Promise<WorkOrder> {
  const order = await tx.orders.findForUpdate(new OrderId(orderId));
  if (order === null) throw WorkOrderApplicationError.orderNotFound();
  return order;
}

/** La hora se lee con la orden ya bloqueada: nunca es anterior a lo que dejo quien la tenia. */
const lockedNow = (tx: WorkOrderTransaction) => new Date(tx.clock.now().getTime());

/** El hecho se anota en el historial de la orden, con su revision vigente. */
function effect(order: WorkOrder, entry: TimeEntry) {
  const { lineId, technicianId } = entry;
  return {
    subject: { kind: "order" as const, id: order.id.value },
    revision: order.revision,
    result: timeEntryToDto(entry),
    details: {
      entryId: entry.id.value,
      lineId: lineId.value,
      technicianId,
      version: entry.version,
    },
  };
}

async function create(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  key: string,
  business: Readonly<Record<string, unknown>> & { readonly orderId: string },
  build: (order: WorkOrder, id: string, actorId: string, at: Date) => TimeEntry,
): Promise<TimeChangeResult> {
  const { status, value } = await runCommand<TimeEntryDto>(
    unitOfWork,
    scope,
    operation,
    key,
    business,
    async (tx, actorId) => {
      const order = await lockOrder(tx, business.orderId);
      // Una orden cerrada no acepta trabajo nuevo (R1).
      if (order.closed) throw OrderError.closed();
      const entry = build(order, tx.idGenerator.newId(), actorId, lockedNow(tx));
      if (!(await tx.timeEntries.insert(entry))) throw WorkOrderApplicationError.idTaken();
      return effect(order, entry);
    },
  );
  return { status, entry: value };
}

async function change(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  input: TimeEntryChangeInput,
  payload: Readonly<Record<string, unknown>>,
  apply: (entry: TimeEntry, order: WorkOrder, actorId: string, at: Date) => TimeEntry,
): Promise<TimeChangeResult> {
  const { entryId, expectedVersion } = input;
  const { status, value } = await runCommand<TimeEntryDto>(
    unitOfWork,
    scope,
    operation,
    input.idempotencyKey,
    { entryId, expectedVersion, ...payload },
    async (tx, actorId) => {
      const id = new TimeEntryId(entryId);
      const found = await tx.timeEntries.findById(id);
      if (found === null) throw WorkOrderApplicationError.timeEntryNotFound();
      const order = await lockOrder(tx, found.orderId.value);
      // Se relee con la orden bloqueada: pudo cambiar mientras se esperaba.
      const current = (await tx.timeEntries.findById(id)) ?? found;
      current.requireVersion(expectedVersion);
      const next = apply(current, order, actorId, lockedNow(tx));
      if (!(await tx.timeEntries.update(next, expectedVersion))) {
        throw TimeEntryError.lostChange(expectedVersion);
      }
      return effect(order, next);
    },
  );
  return { status, entry: value };
}
