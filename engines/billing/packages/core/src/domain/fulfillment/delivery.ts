import { DeliveryLine } from "./delivery-line.js";
import { FulfillmentError } from "./errors.js";
import { FulfillmentRules } from "./rules.js";

export interface DeliveryProps {
  readonly id: string;
  readonly saleId: string;
  readonly lines: readonly DeliveryLine[];
  readonly occurredAt?: Date | null | undefined;
}

/** Hecho de entrega fisica de una venta confirmada; inmutable y con lineas hacia SaleLine. */
export class Delivery {
  readonly id: string;
  readonly saleId: string;
  readonly lines: readonly DeliveryLine[];
  readonly occurredAt: Date | null;

  constructor(props: DeliveryProps) {
    if (typeof props !== "object" || props === null) {
      throw FulfillmentError.invalidDeliveryId();
    }
    this.id = FulfillmentRules.text(props.id, FulfillmentError.invalidDeliveryId);
    this.saleId = FulfillmentRules.text(props.saleId, FulfillmentError.invalidSaleId);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw FulfillmentError.invalidLine("a delivery needs at least one line");
    }
    const seen = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof DeliveryLine)) {
        throw FulfillmentError.invalidLine("each line must be a DeliveryLine");
      }
      if (seen.has(line.saleLineId)) {
        throw FulfillmentError.invalidLine(`duplicate sale line ${line.saleLineId}`);
      }
      seen.add(line.saleLineId);
    }
    this.lines = Object.freeze([...props.lines]);
    this.occurredAt = FulfillmentRules.occurredAt(props.occurredAt);
    Object.freeze(this);
  }
}
