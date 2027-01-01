import type { AppointmentListCriteria, AppointmentRepository } from "../../application/index.js";
import { AppointmentError } from "../../domain/index.js";
import type { Appointment } from "../../domain/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

function matches(appointment: Appointment, criteria: AppointmentListCriteria): boolean {
  const { orderId, lineId, technicianId, status, from, to } = criteria;
  return (
    (orderId === undefined || appointment.orderId.value === orderId) &&
    (lineId === undefined || appointment.lineId?.value === lineId) &&
    (technicianId === undefined || appointment.technicianId === technicianId) &&
    (status === undefined || appointment.status === status) &&
    (from === undefined || appointment.to > from.getTime()) &&
    (to === undefined || appointment.from < to.getTime())
  );
}

export function createMemoryAppointmentRepository(
  state: MemoryCompanyState,
): AppointmentRepository {
  const select = (criteria: AppointmentListCriteria) =>
    [...state.appointments.values()]
      .map((appointment, index) => ({ position: index + 1, appointment }))
      .filter(({ appointment }) => matches(appointment, criteria));
  // Las transacciones en memoria ya estan serializadas.
  const store = (appointment: Appointment) => {
    const taken = [...state.appointments.values()].some(
      (other) => !other.id.equals(appointment.id) && other.overlaps(appointment),
    );
    if (taken) throw AppointmentError.overlap();
    state.appointments.set(appointment.id.value, appointment);
  };
  return {
    async insert(appointment) {
      if (state.appointments.has(appointment.id.value)) return false;
      store(appointment);
      return true;
    },
    async update(appointment, expectedVersion) {
      const current = state.appointments.get(appointment.id.value);
      // Solo un turno programado avanza, y de a una version: realizado y cancelado son finales.
      if (
        current?.version !== expectedVersion ||
        current.status !== "scheduled" ||
        appointment.version !== expectedVersion + 1 ||
        !current.orderId.equals(appointment.orderId) ||
        current.technicianId !== appointment.technicianId
      ) {
        return false;
      }
      store(appointment);
      return true;
    },
    async findById(id) {
      return state.appointments.get(id.value) ?? null;
    },
    async listByOrder(orderId) {
      return select({ orderId: orderId.value }).map(({ appointment }) => appointment);
    },
    async list(criteria, limit, afterPosition = 0) {
      return select(criteria)
        .filter(({ position }) => position > afterPosition)
        .slice(0, limit);
    },
    async count(criteria) {
      return select(criteria).length;
    },
  };
}
