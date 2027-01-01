import type { Decimal } from "@pazos-dev/money";
import type { CreateItemDto } from "../items/dto.js";
import type { OrderType } from "../orders/rules.js";
import type { CustomerDto } from "../shared/value-objects/customer.js";

export const CALENDAR_UNITS = Object.freeze(["day", "month"] as const);
export type CalendarUnit = (typeof CALENDAR_UNITS)[number];

/** Vence en `startDate` y despues cada `every` dias o meses, en la zona del plan. */
export interface CalendarTrigger {
  /** Fecha local YYYY-MM-DD: primer vencimiento y ancla de los siguientes. */
  readonly startDate: string;
  readonly every: number;
  readonly unit: CalendarUnit;
  readonly timeZone: string;
}

/** Vence en `startAt + k * every` (k >= 1) segun las lecturas que informa el host. */
export interface UsageTriggerDto {
  readonly every: Decimal;
  readonly unit: string;
  readonly startAt?: Decimal;
}

export interface UsageTrigger extends UsageTriggerDto {
  readonly startAt: Decimal;
}

/** La cosa a mantener: los datos de la entrada de cada orden generada, sin su id. */
export type PreventiveSubject = Omit<CreateItemDto, "id" | "origin">;

/** Sin `version` copia la vigente al generar. */
export interface PlanTemplate {
  readonly templateId: string;
  readonly version?: number;
}

/** Contenido completo de una version: lo que necesita una orden generada y cuando generarla. */
export interface PreventiveContentDto {
  readonly name: string;
  readonly type: OrderType;
  readonly customer?: CustomerDto;
  readonly subject?: PreventiveSubject;
  readonly description?: string;
  readonly place?: string;
  readonly calendar?: CalendarTrigger;
  readonly usage?: UsageTriggerDto;
  readonly template?: PlanTemplate;
  /** La entrega se promete este tiempo despues de generar la orden (S33). */
  readonly promiseAfterMinutes: number;
}

export interface PreventiveContent extends PreventiveContentDto {
  readonly usage?: UsageTrigger;
}

export interface PreventiveVersion {
  readonly version: number;
  readonly content: PreventiveContent;
  /** Milisegundos de epoca. */
  readonly at: number;
  readonly actorId: string;
}

export interface PreventiveStamp {
  readonly at: number;
  readonly actorId: string;
}

export interface PreventiveChangeDto {
  readonly content: PreventiveContentDto;
  readonly at: Date;
  readonly actorId: string;
}

export type CreatePreventivePlanDto = PreventiveChangeDto & { readonly id: string };

/** Contenido guardado como JSON: las magnitudes de uso van como texto decimal. */
export type StoredPreventiveContentDto = Omit<PreventiveContent, "usage"> & {
  readonly usage?: { readonly every: string; readonly unit: string; readonly startAt: string };
};

export interface StoredPreventivePlanDto {
  readonly id: string;
  readonly versions: readonly {
    readonly content: StoredPreventiveContentDto;
    readonly at: number;
    readonly actorId: string;
  }[];
  readonly deactivated?: PreventiveStamp;
}

export interface UsageReading {
  readonly value: Decimal;
  readonly at: number;
  readonly actorId: string;
}

/** Hasta donde ya se generaron ordenes y cual fue la ultima lectura. */
export interface PreventiveProgress {
  readonly lastReading?: Decimal;
  readonly lastDueDate?: string;
  readonly lastThreshold?: Decimal;
}

export interface StoredPreventiveProgressDto {
  readonly lastReading?: string | undefined;
  readonly lastDueDate?: string | undefined;
  readonly lastThreshold?: string | undefined;
}

/** Ocurrencia guardada: los umbrales van como texto decimal. */
export type StoredPreventiveOccurrenceDto = {
  readonly planId: string;
  readonly planVersion: number;
  readonly orderId: string;
  readonly at: number;
  readonly actorId: string;
  readonly covered: number;
} & (
  | { readonly kind: "calendar"; readonly firstDueDate: string; readonly dueDate: string }
  | { readonly kind: "usage"; readonly firstThreshold: string; readonly threshold: string }
);

/** Vencimientos pendientes agrupados: del primero sin orden al ultimo alcanzado. */
export type PreventiveDue =
  | {
      readonly kind: "calendar";
      readonly firstDueDate: string;
      readonly dueDate: string;
      readonly covered: number;
    }
  | {
      readonly kind: "usage";
      readonly firstThreshold: Decimal;
      readonly threshold: Decimal;
      readonly covered: number;
    };

/** Unica por empresa, plan y vencimiento o umbral, sin depender de la version del plan (R8). */
export type PreventiveOccurrence = PreventiveDue & {
  readonly planId: string;
  readonly planVersion: number;
  readonly orderId: string;
  readonly at: number;
  readonly actorId: string;
};
