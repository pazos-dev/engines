import type { WorkOrder } from "../orders/order.js";
import { OrderError } from "../orders/errors.js";
import { NoteError } from "./errors.js";

export const NOTE_KINDS = Object.freeze(["note", "diagnosis"] as const);
export type NoteKind = (typeof NOTE_KINDS)[number];

export class NoteRules {
  private constructor() {}

  static requireKind(value: NoteKind): NoteKind {
    if (!NOTE_KINDS.includes(value)) throw NoteError.invalidKind();
    return value;
  }

  /** Como maximo un destino, y que sea de la orden. */
  static requireTarget(order: WorkOrder, lineId?: string, itemId?: string): void {
    if (lineId !== undefined && itemId !== undefined) throw NoteError.invalidTarget();
    if (lineId !== undefined) order.line(lineId);
    if (itemId !== undefined && !order.items.some((item) => item.id.value === itemId)) {
      throw OrderError.unknownItem("the order has no item with that id");
    }
  }
}
