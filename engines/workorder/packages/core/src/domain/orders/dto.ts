import type { Intake } from "../intakes/index.js";
import type { CreateItemDto } from "../items/index.js";
import type { CreateLineDto } from "../lines/index.js";
import type { CustomerDto } from "../shared/index.js";
import type { OrderType } from "./rules.js";
import type { OrderNumber } from "./value-objects/order-number.js";

export interface CreateWorkOrderDto {
  readonly id: string;
  readonly number: OrderNumber;
  readonly type: OrderType;
  readonly customer?: CustomerDto;
  readonly intake?: Intake;
  readonly description?: string;
  readonly place?: string;
  readonly items?: readonly CreateItemDto[];
  readonly lines?: readonly CreateLineDto[];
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
