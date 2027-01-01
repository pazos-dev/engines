import type { TimeEntrySource, TimeEntryStatus } from "../../domain/index.js";

export interface TimeTargetInput {
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly technicianId: string;
}

export type StartTimerInput = TimeTargetInput;

export interface AddManualTimeInput extends TimeTargetInput {
  readonly from: Date;
  readonly to: Date;
}

export interface TimeEntryChangeInput {
  readonly idempotencyKey: string;
  readonly entryId: string;
  readonly expectedVersion: number;
}

export interface CorrectTimeInput extends TimeEntryChangeInput {
  /** Reemplazan lo que cuenta; vacio anula la carga. */
  readonly periods: readonly { readonly from: Date; readonly to: Date }[];
  readonly reason: string;
}

export interface TimePeriodDto {
  readonly from: string;
  readonly to?: string;
}

export interface TimeCorrectionViewDto {
  readonly periods: readonly TimePeriodDto[];
  readonly reason: string;
  readonly actorId: string;
  readonly at: string;
}

export interface TimeEntryDto {
  readonly id: string;
  readonly orderId: string;
  readonly lineId: string;
  readonly technicianId: string;
  readonly source: TimeEntrySource;
  readonly status: TimeEntryStatus;
  readonly version: number;
  /** Lo medido o cargado originalmente. */
  readonly periods: readonly TimePeriodDto[];
  /** En orden; la ultima es la que cuenta. */
  readonly corrections: readonly TimeCorrectionViewDto[];
  readonly createdBy: string;
  readonly createdAt: string;
}

/** Con el tiempo que cuenta, calculado contra el reloj del backend. */
export interface TimeEntryViewDto extends TimeEntryDto {
  readonly elapsedMs: number;
}

export interface TimeChangeResult {
  readonly status: "applied" | "replayed";
  readonly entry: TimeEntryDto;
}

export interface TimeListFilter {
  readonly orderId?: string;
  readonly lineId?: string;
  readonly technicianId?: string;
  readonly open?: boolean;
}

export interface OrderTimeDto {
  readonly orderId: string;
  readonly totalMs: number;
  /** Solo las lineas con cargas, en el orden de la orden. */
  readonly lines: readonly { readonly lineId: string; readonly totalMs: number }[];
  /** Ordenados por technicianId. */
  readonly technicians: readonly { readonly technicianId: string; readonly totalMs: number }[];
}

export interface TechnicianTimeDto {
  readonly technicianId: string;
  readonly totalMs: number;
}
