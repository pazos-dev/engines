export type TimeEntrySource = "stopwatch" | "manual";

export type TimeEntryStatus = "running" | "paused" | "stopped";

/** Milisegundos de epoca; sin `to` mientras el cronometro corre. */
export interface TimePeriod {
  readonly from: number;
  readonly to?: number;
}

/** Ajuste auditado: sus periodos reemplazan a los medidos sin borrarlos; vacio anula la carga. */
export interface TimeCorrection {
  readonly periods: readonly TimePeriod[];
  readonly reason: string;
  readonly actorId: string;
  readonly at: number;
}

export interface TimeEntryTargetDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly technicianId: string;
  /** Quien registra, que puede no ser el tecnico. */
  readonly actorId: string;
  readonly at: Date;
}

export interface ManualTimeDto extends TimeEntryTargetDto {
  readonly from: Date;
  readonly to: Date;
}

export interface TimeCorrectionDto {
  readonly periods: readonly { readonly from: Date; readonly to: Date }[];
  readonly reason: string;
  readonly actorId: string;
  readonly at: Date;
}

/** Carga guardada tal como la entrega un adaptador. */
export interface StoredTimeEntryDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly technicianId: string;
  readonly source: TimeEntrySource;
  readonly status: TimeEntryStatus;
  readonly periods: readonly TimePeriod[];
  readonly corrections: readonly TimeCorrection[];
  readonly createdBy: string;
  readonly createdAt: number;
  readonly version: number;
}
