import type { Appointment } from "../../domain/index.js";
import type { AppointmentDto } from "./dto.js";

const iso = (ms: number) => new Date(ms).toISOString();

export function appointmentToDto(appointment: Appointment): AppointmentDto {
  const { lineId, cancellation } = appointment;
  return {
    id: appointment.id.value,
    orderId: appointment.orderId.value,
    ...(lineId === undefined ? {} : { lineId: lineId.value }),
    technicianId: appointment.technicianId,
    from: iso(appointment.from),
    to: iso(appointment.to),
    place: appointment.place,
    status: appointment.status,
    ...(cancellation === undefined
      ? {}
      : { cancellation: { ...cancellation, at: iso(cancellation.at) } }),
    version: appointment.version,
    createdBy: appointment.createdBy,
    createdAt: iso(appointment.createdAt),
  };
}
