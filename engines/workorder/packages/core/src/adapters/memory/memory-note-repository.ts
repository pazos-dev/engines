import type { NoteRepository } from "../../application/index.js";
import type { MemoryCompanyState } from "./memory-state.js";

export function createMemoryNoteRepository(state: MemoryCompanyState): NoteRepository {
  return {
    async insert(note) {
      if (state.notes.has(note.id.value)) return false;
      state.notes.set(note.id.value, note);
      return true;
    },
    async appendVersion(id, content, expectedVersion) {
      const current = state.notes.get(id.value);
      if (current?.version !== expectedVersion) return false;
      state.notes.set(id.value, current.correct(content));
      return true;
    },
    async findById(id) {
      return state.notes.get(id.value) ?? null;
    },
    async listByOrder(orderId) {
      return [...state.notes.values()].filter((note) => note.orderId.equals(orderId));
    },
  };
}
