import { FulfillmentError } from "./errors.js";
import { ReturnLine } from "./return-line.js";
import { FulfillmentRules } from "./rules.js";

export type ReturnDirection = "customer" | "supplier";

export interface ReturnProps {
  readonly id: string;
  readonly direction: ReturnDirection;
  readonly saleId?: string | null | undefined;
  readonly purchaseId?: string | null | undefined;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt?: Date | null | undefined;
  readonly lines: readonly ReturnLine[];
}

/** Devolucion fisica inmutable de cliente (entrada) o a proveedor (salida). */
export class Return {
  readonly id: string;
  readonly direction: ReturnDirection;
  readonly saleId: string | null;
  readonly purchaseId: string | null;
  readonly reason: string;
  readonly actorId: string;
  readonly occurredAt: Date | null;
  readonly lines: readonly ReturnLine[];

  constructor(props: ReturnProps) {
    if (typeof props !== "object" || props === null) {
      throw FulfillmentError.invalidReturnId();
    }
    this.id = FulfillmentRules.text(props.id, FulfillmentError.invalidReturnId);
    if (props.direction !== "customer" && props.direction !== "supplier") {
      throw FulfillmentError.invalidReturnDirection(props.direction);
    }
    this.direction = props.direction;
    this.saleId = normalizeSourceId(props.saleId, "saleId");
    this.purchaseId = normalizeSourceId(props.purchaseId, "purchaseId");
    if (this.direction === "customer") {
      if (this.saleId === null || this.purchaseId !== null) {
        throw FulfillmentError.invalidReturnSource(
          "a customer return requires saleId and no purchaseId",
        );
      }
    } else if (this.purchaseId === null || this.saleId !== null) {
      throw FulfillmentError.invalidReturnSource(
        "a supplier return requires purchaseId and no saleId",
      );
    }
    this.reason = FulfillmentRules.text(props.reason, FulfillmentError.invalidReturnReason);
    this.actorId = FulfillmentRules.text(props.actorId, FulfillmentError.invalidReturnActor);
    this.occurredAt = FulfillmentRules.occurredAt(props.occurredAt);
    if (!Array.isArray(props.lines) || props.lines.length === 0) {
      throw FulfillmentError.invalidReturnLine("a return needs at least one line");
    }
    const seen = new Set<string>();
    for (const line of props.lines) {
      if (!(line instanceof ReturnLine)) {
        throw FulfillmentError.invalidReturnLine("each line must be a ReturnLine");
      }
      if (seen.has(line.sourceLineId)) {
        throw FulfillmentError.invalidReturnLine(`duplicate source line ${line.sourceLineId}`);
      }
      seen.add(line.sourceLineId);
    }
    this.lines = Object.freeze([...props.lines]);
    Object.freeze(this);
  }

  sourceId(): string {
    const value = this.direction === "customer" ? this.saleId : this.purchaseId;
    if (value === null) {
      throw new Error("invariant: return source is missing");
    }
    return value;
  }
}

function normalizeSourceId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw FulfillmentError.invalidReturnSource(`${field} must be a non-empty string when present`);
  }
  return value.trim();
}
