import type { Decimal } from "@pazos-dev/money";
import type { CalendarTrigger, CustomerDto, OrderType, PlanTemplate } from "../../domain/index.js";
import type { PreventiveContentDto, PreventiveSubject } from "../../domain/index.js";
import type { OrderDto } from "../orders/dto.js";

export type CreatePreventivePlanInput = PreventiveContentDto & { readonly idempotencyKey: string };

export interface DeactivatePreventivePlanInput {
  readonly idempotencyKey: string;
  readonly planId: string;
  readonly expectedVersion: number;
}

/** El contenido reemplaza entero al vigente, en una version nueva. */
export type RevisePreventivePlanInput = PreventiveContentDto & DeactivatePreventivePlanInput;

export interface RecordReadingInput {
  readonly idempotencyKey: string;
  readonly planId: string;
  readonly value: Decimal;
}

export interface GenerateDueInput {
  readonly idempotencyKey: string;
  readonly planId: string;
}

export interface PreventiveContentViewDto {
  readonly name: string;
  readonly type: OrderType;
  readonly customer?: CustomerDto;
  readonly subject?: PreventiveSubject;
  readonly description?: string;
  readonly place?: string;
  readonly calendar?: CalendarTrigger;
  readonly usage?: { readonly every: string; readonly unit: string; readonly startAt: string };
  readonly template?: PlanTemplate;
  readonly promiseAfterMinutes: number;
}

export type PreventiveVersionDto = PreventiveContentViewDto & {
  readonly version: number;
  readonly actorId: string;
  readonly at: string;
};

/** El contenido es el de la version vigente, que es la ultima de `versions`. */
export type PreventivePlanDto = PreventiveContentViewDto & {
  readonly id: string;
  readonly version: number;
  readonly versions: readonly PreventiveVersionDto[];
  readonly deactivated?: { readonly at: string; readonly actorId: string };
};

/** Como se lee: con la ultima lectura y hasta donde ya genero ordenes. */
export type PreventivePlanViewDto = PreventivePlanDto & {
  readonly lastReading?: string;
  readonly lastDueDate?: string;
  readonly lastThreshold?: string;
};

export type PreventiveOccurrenceDto = {
  readonly planId: string;
  readonly planVersion: number;
  readonly orderId: string;
  readonly at: string;
  readonly actorId: string;
  /** Vencimientos agrupados en la orden. */
  readonly covered: number;
} & (
  | { readonly kind: "calendar"; readonly firstDueDate: string; readonly dueDate: string }
  | { readonly kind: "usage"; readonly firstThreshold: string; readonly threshold: string }
);

export interface UsageReadingDto {
  readonly planId: string;
  readonly value: string;
  readonly at: string;
  readonly actorId: string;
}

export interface PreventivePlanChangeResult {
  readonly status: "applied" | "replayed";
  readonly plan: PreventivePlanDto;
}

export interface UsageReadingResult {
  readonly status: "applied" | "replayed";
  readonly reading: UsageReadingDto;
}

/** Sin nada vencido las dos listas quedan vacias. */
export interface GenerateDueResult {
  readonly status: "applied" | "replayed";
  readonly orders: readonly OrderDto[];
  readonly occurrences: readonly PreventiveOccurrenceDto[];
}

export interface PreventivePlanListFilter {
  readonly active?: boolean;
}
