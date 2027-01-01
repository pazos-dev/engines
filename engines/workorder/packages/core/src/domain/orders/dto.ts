import type { Intake } from "../intakes/index.js";
import type { CreateItemDto } from "../items/index.js";
import type { CopiedLineDto, CreateLineDto } from "../lines/index.js";
import type { CreateOutputDto } from "../outputs/dto.js";
import type { Destination } from "../outputs/rules.js";
import type { CustomerDto } from "../shared/index.js";
import type { WorkOrder } from "./order.js";
import type { OrderType } from "./rules.js";
import type { ThingRef } from "./value-objects/closure.js";
import type { OrderNumber } from "./value-objects/order-number.js";

export interface CreateWorkOrderDto {
  readonly id: string;
  readonly number: OrderNumber;
  readonly type: OrderType;
  readonly customer?: CustomerDto;
  readonly intake?: Intake;
  /** Orden cerrada de la que esta es retrabajo (S31). */
  readonly original?: WorkOrder;
  readonly description?: string;
  readonly place?: string;
  readonly items?: readonly CreateItemDto[];
  readonly lines?: readonly CreateLineDto[];
  /** Lineas de una plantilla; van despues de las cargadas a mano (S25). */
  readonly copiedLines?: readonly CopiedLineDto[];
  readonly outputs?: readonly CreateOutputDto[];
  readonly openedAt: Date;
  readonly openedBy: string;
  readonly promisedAt: Date;
}

export interface RescheduleDto {
  readonly promisedAt: Date;
  readonly reason: string;
  readonly at: Date;
  readonly actorId: string;
}

export interface PlanDestinationDto {
  readonly target: ThingRef;
  readonly destination: Destination;
  readonly reason: string;
}

export interface RecordDestinationDto {
  readonly target: ThingRef;
  readonly destination: Destination;
  /** Obligatorio si difiere de lo previsto, vuelve sin reparar o no se completo (S20). */
  readonly reason?: string;
  readonly at: Date;
  readonly actorId: string;
}

export interface CloseOrderDto {
  /** Obligatorio en una orden sin lineas. */
  readonly reason?: string;
  /** Cronometros sin cortar de la orden, que viven fuera del agregado (R8). */
  readonly openTimers?: number;
  readonly at: Date;
  readonly actorId: string;
}

export interface HandoverDto {
  readonly id: string;
  readonly things: readonly ThingRef[];
  readonly receivedBy: string;
  readonly at: Date;
  readonly actorId: string;
}

export interface ReentryDto {
  readonly id: string;
  readonly things: readonly ThingRef[];
  readonly broughtBy: string;
  readonly at: Date;
  readonly actorId: string;
}

export interface ReopenDto {
  readonly reason: string;
  readonly at: Date;
  readonly actorId: string;
}
