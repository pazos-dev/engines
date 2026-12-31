import { ItemId } from "../items/value-objects/item-id.js";
import { LineId } from "../lines/value-objects/line-id.js";
import type { OrderId } from "../orders/value-objects/order-id.js";
import type { CreateNoteDto, NoteContentDto } from "./dto.js";
import { NoteError } from "./errors.js";
import { NoteRules } from "./rules.js";
import type { NoteKind } from "./rules.js";
import { NoteId } from "./value-objects/note-id.js";
import { NoteVersion } from "./value-objects/note-version.js";

interface NoteState {
  readonly id: NoteId;
  readonly orderId: OrderId;
  readonly kind: NoteKind;
  readonly lineId: LineId | undefined;
  readonly itemId: ItemId | undefined;
  readonly versions: readonly NoteVersion[];
}

/**
 * Nota o diagnostico de una orden, fuera de su agregado: no cambia la orden ni su revision. Las
 * versiones solo se agregan; el tipo y el destino quedan fijos.
 */
export class Note {
  readonly id: NoteId;
  readonly orderId: OrderId;
  readonly kind: NoteKind;
  readonly lineId: LineId | undefined;
  readonly itemId: ItemId | undefined;
  readonly versions: readonly NoteVersion[];

  private constructor(state: NoteState) {
    this.id = state.id;
    this.orderId = state.orderId;
    this.kind = state.kind;
    this.lineId = state.lineId;
    this.itemId = state.itemId;
    this.versions = Object.freeze([...state.versions]);
    Object.freeze(this);
  }

  static create(dto: CreateNoteDto): Note {
    const { order, lineId, itemId } = dto;
    NoteRules.requireTarget(order, lineId, itemId);
    return new Note({
      id: new NoteId(dto.id),
      orderId: order.id,
      kind: NoteRules.requireKind(dto.kind),
      lineId: lineId === undefined ? undefined : new LineId(lineId),
      itemId: itemId === undefined ? undefined : new ItemId(itemId),
      versions: [new NoteVersion(1, dto)],
    });
  }

  /** Numero de la version vigente. */
  get version(): number {
    return this.versions.length;
  }

  requireVersion(expected: number): void {
    if (expected !== this.version) throw NoteError.staleVersion(expected, this.version);
  }

  /** La correccion es el contenido completo de una version nueva. */
  correct(dto: NoteContentDto): Note {
    return new Note({
      ...this,
      versions: [...this.versions, new NoteVersion(this.version + 1, dto)],
    });
  }
}
