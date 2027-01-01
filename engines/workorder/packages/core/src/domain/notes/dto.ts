import type { WorkOrder } from "../orders/order.js";
import type { NoteKind } from "./rules.js";

export interface NoteContentDto {
  readonly text: string;
  readonly attachmentIds?: readonly string[];
  readonly at: Date;
  readonly actorId: string;
}

export interface CreateNoteDto extends NoteContentDto {
  readonly id: string;
  /** Orden a la que pertenece; el destino se valida contra ella. */
  readonly order: WorkOrder;
  readonly kind: NoteKind;
  readonly lineId?: string;
  readonly itemId?: string;
}
