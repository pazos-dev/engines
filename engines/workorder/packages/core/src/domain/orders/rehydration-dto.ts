/**
 * Estado guardado de una orden tal como lo entrega un adaptador: datos planos, cantidades como
 * texto decimal exacto e instantes de hechos en milisegundos de epoca.
 */
import type { CreateItemDto } from "../items/dto.js";
import type { HoldPeriod, LineStep, ServiceRef, TemplateRef } from "../lines/dto.js";
import type { LineStatus } from "../lines/rules.js";
import type { CreateMaterialFactDto } from "../materials/dto.js";
import type { CreateOutputDto, DestinationRecord } from "../outputs/dto.js";
import type { CustomerDto } from "../shared/index.js";
import type { OrderType } from "./rules.js";
import type { Closure, Handover, Reentry } from "./value-objects/closure.js";

export interface StoredMaterialDto {
  readonly materialRef: string;
  readonly quantity: string;
  readonly unit: string;
}

export type StoredMaterialFactDto = Omit<CreateMaterialFactDto, "quantity"> & {
  readonly quantity: string;
};

export interface StoredLineDto {
  readonly id: string;
  readonly description: string;
  readonly quantity: string;
  readonly service?: ServiceRef;
  readonly itemIds: readonly string[];
  readonly steps: readonly LineStep[];
  readonly assignees: readonly string[];
  readonly materials: readonly StoredMaterialDto[];
  readonly status: LineStatus;
  readonly revision: number;
  readonly reason?: string;
  readonly heldFrom?: LineStatus;
  readonly holds: readonly (Pick<HoldPeriod, "from"> & { readonly to?: number })[];
  readonly executedQuantity: string;
  readonly consumption: readonly StoredMaterialDto[];
  readonly unpublishedFacts: readonly StoredMaterialFactDto[];
  readonly template?: TemplateRef;
  readonly estimatedMinutes?: number;
}

export type StoredItemDto = CreateItemDto & {
  readonly destination?: DestinationRecord;
  readonly stocked?: boolean;
};

export type StoredOutputDto = CreateOutputDto & {
  readonly destination?: DestinationRecord;
  readonly stocked: boolean;
};

export interface StoredDeadlineChangeDto {
  readonly previousPromisedAt: Date;
  readonly promisedAt: Date;
  readonly at: Date;
  readonly reason: string;
  readonly actorId: string;
  readonly waitedMs: number;
}

export interface StoredOrderDto {
  readonly id: string;
  readonly number: number;
  readonly type: OrderType;
  readonly customer?: CustomerDto;
  readonly intakeId?: string;
  readonly originalOrderId?: string;
  readonly description?: string;
  readonly place?: string;
  readonly items: readonly StoredItemDto[];
  readonly lines: readonly StoredLineDto[];
  readonly outputs: readonly StoredOutputDto[];
  readonly closures: readonly Closure[];
  readonly handovers: readonly Handover[];
  /** Ausente equivale a ninguno: estados anteriores a S35. */
  readonly reentries?: readonly Reentry[];
  readonly openedAt: Date;
  readonly openedBy: string;
  readonly promisedAt: Date;
  readonly deadlineChanges: readonly StoredDeadlineChangeDto[];
  readonly revision: number;
}
