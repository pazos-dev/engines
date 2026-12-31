import type { Note, NoteContentDto, NoteId, OrderId } from "../../domain/index.js";

/** Solo agrega: ni las notas ni sus versiones se editan o borran (S23). */
export interface NoteRepository {
  /** false si el id ya existe. */
  insert(note: Note): Promise<boolean>;
  /**
   * Agrega una version a la nota guardada solo si la vigente es `expectedVersion`. Recibe solo el
   * contenido nuevo: las versiones anteriores, el tipo y el destino no se pueden reescribir.
   */
  appendVersion(id: NoteId, content: NoteContentDto, expectedVersion: number): Promise<boolean>;
  findById(id: NoteId): Promise<Note | null>;
  /** En orden de creacion. */
  listByOrder(orderId: OrderId): Promise<readonly Note[]>;
}
