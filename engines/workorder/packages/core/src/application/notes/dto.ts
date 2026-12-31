import type { NoteKind } from "../../domain/index.js";

export interface AddNoteInput {
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly kind: NoteKind;
  readonly text: string;
  readonly attachmentIds?: readonly string[];
  readonly lineId?: string;
  readonly itemId?: string;
}

/** La version nueva reemplaza texto y adjuntos: omitir `attachmentIds` la deja sin adjuntos. */
export interface CorrectNoteInput {
  readonly idempotencyKey: string;
  readonly orderId: string;
  readonly noteId: string;
  readonly expectedVersion: number;
  readonly text: string;
  readonly attachmentIds?: readonly string[];
}

export interface NoteVersionDto {
  readonly version: number;
  readonly text: string;
  readonly attachmentIds: readonly string[];
  readonly actorId: string;
  readonly at: string;
}

export interface NoteDto {
  readonly id: string;
  readonly orderId: string;
  readonly kind: NoteKind;
  readonly lineId?: string;
  readonly itemId?: string;
  /** Numero de la version vigente, que es la ultima de `versions`. */
  readonly version: number;
  readonly versions: readonly NoteVersionDto[];
}

export interface NoteChangeResult {
  readonly status: "applied" | "replayed";
  readonly note: NoteDto;
}
