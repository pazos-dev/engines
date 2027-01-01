import { LineId } from "../lines/value-objects/line-id.js";
import { OrderId } from "../orders/value-objects/order-id.js";
import { TextRules } from "../shared/rules/text.js";
import type {
  AppointmentCancellation,
  AppointmentStatus,
  CancelAppointmentDto,
  RescheduleAppointmentDto,
  ScheduleAppointmentDto,
  StoredAppointmentDto,
} from "./dto.js";
import { AppointmentError } from "./errors.js";
import { AppointmentRules } from "./rules.js";
import { AppointmentId } from "./value-objects/appointment-id.js";

interface AppointmentState {
  readonly id: AppointmentId;
  readonly orderId: OrderId;
  readonly lineId: LineId | undefined;
  readonly technicianId: string;
  readonly from: number;
  readonly to: number;
  readonly place: string;
  readonly status: AppointmentStatus;
  readonly cancellation: AppointmentCancellation | undefined;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly version: number;
}

const requireText = (value: unknown) =>
  TextRules.requireText(value, () => AppointmentError.invalid());

/**
 * Turno de un tecnico en [from, to) (S27): programado y despues realizado o cancelado, sin vuelta
 * atras (R8).
 */
export class Appointment {
  readonly id: AppointmentId;
  readonly orderId: OrderId;
  readonly lineId: LineId | undefined;
  readonly technicianId: string;
  /** Milisegundos de epoca. */
  readonly from: number;
  readonly to: number;
  readonly place: string;
  readonly status: AppointmentStatus;
  readonly cancellation: AppointmentCancellation | undefined;
  readonly createdBy: string;
  readonly createdAt: number;
  /** Sube con cada cambio; es la que un comando compara con su expectedVersion. */
  readonly version: number;

  private constructor(state: AppointmentState) {
    this.id = state.id;
    this.orderId = state.orderId;
    this.lineId = state.lineId;
    this.technicianId = state.technicianId;
    this.from = state.from;
    this.to = state.to;
    this.place = state.place;
    this.status = state.status;
    this.cancellation = state.cancellation;
    this.createdBy = state.createdBy;
    this.createdAt = state.createdAt;
    this.version = state.version;
    Object.freeze(this);
  }

  static schedule(dto: ScheduleAppointmentDto): Appointment {
    return new Appointment({
      id: new AppointmentId(dto.id),
      orderId: new OrderId(dto.orderId),
      lineId: dto.lineId === undefined ? undefined : new LineId(dto.lineId),
      technicianId: requireText(dto.technicianId),
      ...AppointmentRules.requirePeriod(dto.from, dto.to),
      place: requireText(dto.place),
      status: "scheduled",
      cancellation: undefined,
      createdBy: requireText(dto.actorId),
      createdAt: AppointmentRules.requireTime(dto.at),
      version: 1,
    });
  }

  /** Reconstruccion desde lo guardado; solo la usan los adaptadores. */
  static rehydrate(stored: StoredAppointmentDto): Appointment {
    AppointmentRules.requireStored(stored);
    return new Appointment({
      ...stored,
      id: new AppointmentId(stored.id),
      orderId: new OrderId(stored.orderId),
      lineId: stored.lineId === undefined ? undefined : new LineId(stored.lineId),
      cancellation:
        stored.cancellation === undefined ? undefined : Object.freeze({ ...stored.cancellation }),
    });
  }

  requireVersion(expected: number): void {
    if (expected !== this.version) {
      throw AppointmentError.staleVersion(expected, this.version);
    }
  }

  /** Programado y todavia sin empezar: es lo que el cierre de la orden cancela. */
  isUpcoming(at: Date): boolean {
    return this.status === "scheduled" && this.from > AppointmentRules.requireTime(at);
  }

  /** Mismo tecnico y periodos que se pisan; un cancelado no bloquea y seguidos no se pisan. */
  overlaps(other: Appointment): boolean {
    return (
      this.status !== "cancelled" &&
      other.status !== "cancelled" &&
      this.technicianId === other.technicianId &&
      this.from < other.to &&
      other.from < this.to
    );
  }

  reschedule(dto: RescheduleAppointmentDto): Appointment {
    this.requireScheduled("reschedule");
    return this.change({
      ...AppointmentRules.requirePeriod(dto.from, dto.to),
      place: dto.place === undefined ? this.place : requireText(dto.place),
    });
  }

  complete(): Appointment {
    this.requireScheduled("complete");
    return this.change({ status: "done" });
  }

  cancel(dto: CancelAppointmentDto): Appointment {
    this.requireScheduled("cancel");
    const cancellation = Object.freeze({
      reason: TextRules.requireText(dto.reason, () => AppointmentError.reasonRequired()),
      actorId: requireText(dto.actorId),
      at: AppointmentRules.requireTime(dto.at),
    });
    return this.change({ status: "cancelled", cancellation });
  }

  private requireScheduled(action: string): void {
    if (this.status !== "scheduled") {
      throw AppointmentError.notScheduled(this.status, action);
    }
  }

  private change(changes: Partial<AppointmentState>): Appointment {
    return new Appointment({ ...this, ...changes, version: this.version + 1 });
  }
}
