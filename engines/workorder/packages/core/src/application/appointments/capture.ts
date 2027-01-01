/** Captura de la entrada de los comandos de turnos, como la de las ordenes. */
import { date, object } from "../orders/capture.js";
import type {
  AppointmentChangeInput,
  CancelAppointmentInput,
  RescheduleAppointmentInput,
  ScheduleAppointmentInput,
} from "./dto.js";

const change = (input: AppointmentChangeInput) => ({
  idempotencyKey: input.idempotencyKey,
  appointmentId: input.appointmentId,
  expectedVersion: input.expectedVersion,
});

export const capture = {
  schedule: (input: ScheduleAppointmentInput) =>
    object(input, (i) => ({
      idempotencyKey: i.idempotencyKey,
      orderId: i.orderId,
      lineId: i.lineId,
      technicianId: i.technicianId,
      from: date(i.from),
      to: date(i.to),
      place: i.place,
    })),
  change: (input: AppointmentChangeInput) => object(input, change),
  reschedule: (input: RescheduleAppointmentInput) =>
    object(input, (i) => ({ ...change(i), from: date(i.from), to: date(i.to), place: i.place })),
  cancel: (input: CancelAppointmentInput) =>
    object(input, (i) => ({ ...change(i), reason: i.reason })),
};
