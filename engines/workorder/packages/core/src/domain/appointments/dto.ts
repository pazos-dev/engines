export const APPOINTMENT_STATUSES = Object.freeze(["scheduled", "done", "cancelled"] as const);

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export interface AppointmentCancellation {
  readonly reason: string;
  readonly actorId: string;
  readonly at: number;
}

export interface ScheduleAppointmentDto {
  readonly id: string;
  readonly orderId: string;
  /** Sin linea, el turno es de la orden. */
  readonly lineId?: string | undefined;
  readonly technicianId: string;
  readonly from: Date;
  readonly to: Date;
  readonly place: string;
  readonly actorId: string;
  readonly at: Date;
}

export interface RescheduleAppointmentDto {
  readonly from: Date;
  readonly to: Date;
  /** Omitido, conserva el lugar. */
  readonly place?: string | undefined;
}

export interface CancelAppointmentDto {
  readonly reason: string;
  readonly actorId: string;
  readonly at: Date;
}

/** Turno guardado tal como lo entrega un adaptador; instantes en milisegundos de epoca. */
export interface StoredAppointmentDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId?: string | undefined;
  readonly technicianId: string;
  readonly from: number;
  readonly to: number;
  readonly place: string;
  readonly status: AppointmentStatus;
  readonly cancellation?: AppointmentCancellation | undefined;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly version: number;
}
