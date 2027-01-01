import type { Note } from "../../domain/index.js";
import type { NoteDto } from "./dto.js";

export function noteToDto(note: Note): NoteDto {
  const { lineId, itemId } = note;
  return {
    id: note.id.value,
    orderId: note.orderId.value,
    kind: note.kind,
    ...(lineId === undefined ? {} : { lineId: lineId.value }),
    ...(itemId === undefined ? {} : { itemId: itemId.value }),
    version: note.version,
    versions: note.versions.map((entry) => ({
      version: entry.version,
      text: entry.text,
      attachmentIds: [...entry.attachmentIds],
      actorId: entry.actorId,
      at: entry.at.toISOString(),
    })),
  };
}
