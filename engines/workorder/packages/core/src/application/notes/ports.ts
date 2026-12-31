import type { Note, NoteId, OrderId } from "../../domain/index.js";

/** Solo agrega: ni las notas ni sus versiones se editan o borran (S23). */
export interface NoteRepository {
  /** false si el id ya existe. */
  insert(note: Note): Promise<boolean>;
  /** Guarda la ultima version de `note` solo si la vigente guardada es `expectedVersion`. */
  appendVersion(note: Note, expectedVersion: number): Promise<boolean>;
  findById(id: NoteId): Promise<Note | null>;
  /** En orden de creacion. */
  listByOrder(orderId: OrderId): Promise<readonly Note[]>;
}
