import {
  Appointment,
  AppointmentError,
  AppointmentId,
  OrderError,
  OrderId,
} from "../../domain/index.js";
import type { CompanyScope, WorkOrder } from "../../domain/index.js";
import { runCommand } from "../orders/command-support.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import { capture } from "./capture.js";
import type {
  AppointmentChangeInput,
  AppointmentChangeResult,
  AppointmentDto,
  CancelAppointmentInput,
  RescheduleAppointmentInput,
  ScheduleAppointmentInput,
} from "./dto.js";
import { appointmentToDto } from "./mappers.js";

const CLOSING_REASON = "the order was closed";

/**
 * Turnos (S27). Como el tiempo, no son cambios de la orden: no piden su revision, pero cada comando
 * la bloquea, asi se serializa con el cierre.
 */
export class AppointmentCommands {
  private constructor() {}

  /** Exige la orden abierta y, si se indica, una linea suya. */
  static async scheduleAppointment(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: ScheduleAppointmentInput,
  ): Promise<AppointmentChangeResult> {
    input = capture.schedule(input);
    const { orderId, lineId, technicianId, from, to, place } = input;
    const { status, value } = await runCommand<AppointmentDto>(
      unitOfWork,
      scope,
      "schedule-appointment",
      input.idempotencyKey,
      { orderId, lineId, technicianId, from, to, place },
      async (tx, actorId) => {
        const order = await lockOrder(tx, orderId);
        if (order.closed) throw OrderError.closed();
        if (lineId !== undefined) order.line(lineId);
        const appointment = Appointment.schedule({
          id: tx.idGenerator.newId(),
          orderId,
          lineId,
          technicianId,
          from,
          to,
          place,
          actorId,
          at: lockedNow(tx),
        });
        if (!(await tx.appointments.insert(appointment))) {
          throw WorkOrderApplicationError.idTaken();
        }
        return effect(order, appointment);
      },
    );
    return { status, appointment: value };
  }

  /** Exige la orden abierta y aplica el mismo control de superposicion que programar. */
  static rescheduleAppointment(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: RescheduleAppointmentInput,
  ): Promise<AppointmentChangeResult> {
    input = capture.reschedule(input);
    const { from, to, place } = input;
    return change(
      unitOfWork,
      scope,
      "reschedule-appointment",
      input,
      { from, to, place },
      (appointment, order) => {
        if (order.closed) throw OrderError.closed();
        return appointment.reschedule({ from, to, place });
      },
    );
  }

  /** Vale tambien con la orden cerrada: registra lo que ya paso. */
  static completeAppointment(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AppointmentChangeInput,
  ): Promise<AppointmentChangeResult> {
    input = capture.change(input);
    return change(unitOfWork, scope, "complete-appointment", input, {}, (appointment) =>
      appointment.complete(),
    );
  }

  /** Vale tambien con la orden cerrada. */
  static cancelAppointment(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CancelAppointmentInput,
  ): Promise<AppointmentChangeResult> {
    input = capture.cancel(input);
    const { reason } = input;
    return change(
      unitOfWork,
      scope,
      "cancel-appointment",
      input,
      { reason },
      (appointment, _order, actorId, at) => appointment.cancel({ reason, actorId, at }),
    );
  }
}

/**
 * Cancela los turnos de la orden que todavia no empezaron, dentro del cierre y con la orden ya
 * bloqueada (R8); devuelve sus ids. Los empezados o pasados quedan como estan.
 */
export async function cancelUpcomingAppointments(
  tx: WorkOrderTransaction,
  orderId: OrderId,
  actorId: string,
): Promise<readonly string[]> {
  const at = lockedNow(tx);
  const cancelled: string[] = [];
  for (const appointment of await tx.appointments.listByOrder(orderId)) {
    if (!appointment.isUpcoming(at)) continue;
    const next = appointment.cancel({ reason: CLOSING_REASON, actorId, at });
    await save(tx, next, appointment.version);
    cancelled.push(next.id.value);
  }
  return cancelled;
}

async function lockOrder(tx: WorkOrderTransaction, orderId: string): Promise<WorkOrder> {
  const order = await tx.orders.findForUpdate(new OrderId(orderId));
  if (order === null) throw WorkOrderApplicationError.orderNotFound();
  return order;
}

/** La hora se lee con la orden ya bloqueada. */
const lockedNow = (tx: WorkOrderTransaction) => new Date(tx.clock.now().getTime());

async function save(
  tx: WorkOrderTransaction,
  appointment: Appointment,
  expectedVersion: number,
): Promise<void> {
  if (!(await tx.appointments.update(appointment, expectedVersion))) {
    throw AppointmentError.lostChange(expectedVersion);
  }
}

/** El hecho se anota en el historial de la orden, con su revision vigente. */
function effect(order: WorkOrder, appointment: Appointment) {
  const { lineId, technicianId } = appointment;
  return {
    subject: { kind: "order" as const, id: order.id.value },
    revision: order.revision,
    result: appointmentToDto(appointment),
    details: {
      appointmentId: appointment.id.value,
      ...(lineId === undefined ? {} : { lineId: lineId.value }),
      technicianId,
      version: appointment.version,
    },
  };
}

async function change(
  unitOfWork: WorkOrderUnitOfWork,
  scope: CompanyScope,
  operation: string,
  input: AppointmentChangeInput,
  payload: Readonly<Record<string, unknown>>,
  apply: (appointment: Appointment, order: WorkOrder, actorId: string, at: Date) => Appointment,
): Promise<AppointmentChangeResult> {
  const { appointmentId, expectedVersion } = input;
  const { status, value } = await runCommand<AppointmentDto>(
    unitOfWork,
    scope,
    operation,
    input.idempotencyKey,
    { appointmentId, expectedVersion, ...payload },
    async (tx, actorId) => {
      const id = new AppointmentId(appointmentId);
      const found = await tx.appointments.findById(id);
      if (found === null) throw WorkOrderApplicationError.appointmentNotFound();
      const order = await lockOrder(tx, found.orderId.value);
      // Se relee con la orden bloqueada: pudo cambiar mientras se esperaba.
      const current = (await tx.appointments.findById(id)) ?? found;
      current.requireVersion(expectedVersion);
      const next = apply(current, order, actorId, lockedNow(tx));
      await save(tx, next, expectedVersion);
      return effect(order, next);
    },
  );
  return { status, appointment: value };
}
