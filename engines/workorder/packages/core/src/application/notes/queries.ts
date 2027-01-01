import { CompanyScope, NoteId, OrderId } from "../../domain/index.js";
import type { WorkOrderUnitOfWork } from "../orders/ports.js";
import type { NoteDto } from "./dto.js";
import { noteToDto } from "./mappers.js";

/** Consultas de notas y diagnosticos, siempre con todas sus versiones. */
export class NoteQueries {
  private constructor() {}

  /** null si la nota no existe en esa orden de la empresa. */
  static async getNote(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
    noteId: string,
  ): Promise<NoteDto | null> {
    const order = new OrderId(orderId);
    const id = new NoteId(noteId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      const note = await tx.notes.findById(id);
      return note === null || !note.orderId.equals(order) ? null : noteToDto(note);
    });
  }

  /** En orden de creacion; null si la orden no existe en la empresa. */
  static async listNotes(
    unitOfWork: WorkOrderUnitOfWork,
    scope: CompanyScope,
    orderId: string,
  ): Promise<readonly NoteDto[] | null> {
    const id = new OrderId(orderId);
    return unitOfWork.runRead(CompanyScope.from(scope), async (tx) => {
      if ((await tx.orders.findById(id)) === null) return null;
      return (await tx.notes.listByOrder(id)).map(noteToDto);
    });
  }
}
