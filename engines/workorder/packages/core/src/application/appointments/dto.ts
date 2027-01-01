import type { AppointmentStatus } from "../../domain/index.js";

export interface ScheduleAppointmentInput {
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly lineId?: string;
  readonly technicianId: string;
  readonly from: Date;
  readonly to: Date;
  readonly place: string;
}

export interface AppointmentChangeInput {
  readonly idempotencyKey: string;
  readonly appointmentId: string;
  readonly expectedVersion: number;
}

export interface RescheduleAppointmentInput extends AppointmentChangeInput {
  readonly from: Date;
  readonly to: Date;
  /** Omitido, conserva el lugar. */
  readonly place?: string;
}

export interface CancelAppointmentInput extends AppointmentChangeInput {
  readonly reason: string;
}

export interface AppointmentDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId?: string;
  readonly technicianId: string;
  readonly from: string;
  readonly to: string;
  readonly place: string;
  readonly status: AppointmentStatus;
  readonly cancellation?: {
    readonly reason: string;
    readonly actorId: string;
    readonly at: string;
  };
  readonly version: number;
  readonly createdBy: string;
  readonly createdAt: string;
}

export interface AppointmentChangeResult {
  readonly status: "applied" | "replayed";
  readonly appointment: AppointmentDto;
}

/** `from` y `to` acotan [from, to): entran los turnos que pisan ese rango. */
export interface AppointmentListFilter {
  readonly orderId?: string;
  readonly lineId?: string;
  readonly technicianId?: string;
  readonly status?: AppointmentStatus;
  readonly from?: Date;
  readonly to?: Date;
}
