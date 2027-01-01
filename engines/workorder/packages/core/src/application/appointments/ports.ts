import type { Appointment, AppointmentId, AppointmentStatus, OrderId } from "../../domain/index.js";

export interface AppointmentListCriteria {
  readonly orderId?: string;
  readonly lineId?: string;
  readonly technicianId?: string;
  readonly status?: AppointmentStatus;
  /** Solo los que terminan despues. */
  readonly from?: Date;
  /** Solo los que empiezan antes. */
  readonly to?: Date;
}

/** La posicion es la clave inmutable del cursor, creciente por orden de creacion. */
export interface ListedAppointment {
  readonly position: number;
  readonly appointment: Appointment;
}

/**
 * Un turno no se borra. `insert` y `update` rechazan con OverlappingAppointmentError el que pise a
 * otro no cancelado del mismo tecnico, tambien bajo concurrencia (S27).
 */
export interface AppointmentRepository {
  /** false si el id ya existe. */
  insert(appointment: Appointment): Promise<boolean>;
  /** Guarda solo si la version vigente es `expectedVersion`. */
  update(appointment: Appointment, expectedVersion: number): Promise<boolean>;
  findById(id: AppointmentId): Promise<Appointment | null>;
  /** Todos los de una orden, en orden de creacion. */
  listByOrder(orderId: OrderId): Promise<readonly Appointment[]>;
  /** Hasta `limit` turnos con posicion mayor que `afterPosition`. */
  list(
    criteria: AppointmentListCriteria,
    limit: number,
    afterPosition?: number,
  ): Promise<readonly ListedAppointment[]>;
  count(criteria: AppointmentListCriteria): Promise<number>;
}
