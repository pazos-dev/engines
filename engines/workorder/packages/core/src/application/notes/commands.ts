import { Note, NoteError, NoteId, OrderId } from "../../domain/index.js";
import type { CompanyScope, WorkOrder } from "../../domain/index.js";
import { capture } from "../orders/capture.js";
import { runCommand } from "../orders/command-support.js";
import { WorkOrderApplicationError } from "../orders/errors.js";
import type { WorkOrderTransaction, WorkOrderUnitOfWork } from "../orders/ports.js";
import type { AddNoteInput, CorrectNoteInput, NoteChangeResult, NoteDto } from "./dto.js";
import { noteToDto } from "./mappers.js";

/**
 * Comandos de notas y diagnosticos. No mutan la orden, asi que no piden expectedRevision; una
 * correccion compite por la version de la nota.
 */
export class NoteCommands {
  private constructor() {}

  static async addNote(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: AddNoteInput,
  ): Promise<NoteChangeResult> {
    input = capture.addNote(input);
    const { orderId, kind, text, attachmentIds, lineId, itemId } = input;
    const { status, value } = await runCommand<NoteDto>(
      unitOfWork,
      scope,
      "add-note",
      input.idempotencyKey,
      { orderId, kind, text, attachmentIds, lineId, itemId },
      async (tx, actorId, at) => {
        const order = await requireOrder(tx, orderId);
        const note = Note.create({
          id: tx.idGenerator.newId(),
          order,
          kind,
          text,
          ...(attachmentIds === undefined ? {} : { attachmentIds }),
          ...(lineId === undefined ? {} : { lineId }),
          ...(itemId === undefined ? {} : { itemId }),
          at,
          actorId,
        });
        if (!(await tx.notes.insert(note))) throw WorkOrderApplicationError.idTaken();
        return effect(order, note);
      },
    );
    return { status, note: value };
  }

  static async correctNote(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    input: CorrectNoteInput,
  ): Promise<NoteChangeResult> {
    input = capture.correctNote(input);
    const { orderId, noteId, expectedVersion, text, attachmentIds } = input;
    const { status, value } = await runCommand<NoteDto>(
      unitOfWork,
      scope,
      "correct-note",
      input.idempotencyKey,
      { orderId, noteId, expectedVersion, text, attachmentIds },
      async (tx, actorId, at) => {
        const order = await requireOrder(tx, orderId);
        const current = await tx.notes.findById(new NoteId(noteId));
        if (current === null || !current.orderId.equals(order.id)) {
          throw WorkOrderApplicationError.noteNotFound();
        }
        current.requireVersion(expectedVersion);
        const content = {
          text,
          ...(attachmentIds === undefined ? {} : { attachmentIds }),
          at,
          actorId,
        };
        const next = current.correct(content);
        if (!(await tx.notes.appendVersion(current.id, content, expectedVersion))) {
          throw NoteError.lostAppend(expectedVersion);
        }
        return effect(order, next);
      },
    );
    return { status, note: value };
  }
}

async function requireOrder(tx: WorkOrderTransaction, orderId: string): Promise<WorkOrder> {
  const order = await tx.orders.findById(new OrderId(orderId));
  if (order === null) throw WorkOrderApplicationError.orderNotFound();
  return order;
}

/** El hecho queda en el historial de la orden, con la revision que esta ya tenia. */
function effect(order: WorkOrder, note: Note) {
  return {
    subject: { kind: "order" as const, id: order.id.value },
    revision: order.revision,
    result: noteToDto(note),
    details: { noteId: note.id.value, version: note.version },
  };
}
