import { PartyId } from "../domain/index.js";
import { PartyApplicationError } from "./errors.js";

const PREFIX = "party:";

/** Cursor opaco de paginacion: codifica el id del ultimo tercero entregado. */
export function encodePartyCursor(id: PartyId): string {
  return `${PREFIX}${encodeURIComponent(id.value)}`;
}

export function decodePartyCursor(cursor: unknown): PartyId {
  if (typeof cursor !== "string" || !cursor.startsWith(PREFIX)) {
    throw PartyApplicationError.invalidCursor();
  }

  let value: string;
  try {
    value = decodeURIComponent(cursor.slice(PREFIX.length));
  } catch {
    throw PartyApplicationError.invalidCursor();
  }

  try {
    return PartyId.from(value);
  } catch {
    throw PartyApplicationError.invalidCursor();
  }
}
