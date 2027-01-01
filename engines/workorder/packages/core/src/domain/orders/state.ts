import type { IntakeId } from "../intakes/index.js";
import type { Item } from "../items/item.js";
import type { Line } from "../lines/line.js";
import type { Output } from "../outputs/output.js";
import type { Customer } from "../shared/value-objects/customer.js";
import type { OrderType } from "./rules.js";
import type { Closure, Handover, Reentry } from "./value-objects/closure.js";
import type { DeadlineChange } from "./value-objects/deadline-change.js";
import type { OrderId } from "./value-objects/order-id.js";
import type { OrderNumber } from "./value-objects/order-number.js";

/** Estado completo de una orden, el que recibe su constructor privado. */
export interface OrderState {
  readonly id: OrderId;
  readonly number: OrderNumber;
  readonly type: OrderType;
  readonly customer: Customer | undefined;
  readonly intakeId: IntakeId | undefined;
  readonly originalOrderId: OrderId | undefined;
  readonly description: string | undefined;
  readonly place: string | undefined;
  readonly items: readonly Item[];
  readonly lines: readonly Line[];
  readonly outputs: readonly Output[];
  readonly closures: readonly Closure[];
  readonly handovers: readonly Handover[];
  readonly reentries: readonly Reentry[];
  readonly openedAt: Date;
  readonly openedBy: string;
  readonly promisedAt: Date;
  readonly deadlineChanges: readonly DeadlineChange[];
  readonly revision: number;
}
