import { NoteError } from "../../domain/index.js";
import type { InvoiceDirection } from "../../domain/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { ListNotesQuery, NoteDto } from "./dto.js";
import { toNoteDto } from "./note-mappers.js";
import type { NoteFilter, NoteReader } from "./ports.js";

/** Consultas CQRS y keyset de notas por la empresa del ambito activo. */
export class NoteQueries {
  private constructor() {}

  static async get(reader: NoteReader, rawId: string): Promise<NoteDto | null> {
    if (typeof rawId !== "string" || rawId.trim() === "") {
      throw NoteError.invalidId();
    }
    const note = await reader.findById(rawId.trim());
    return note === null ? null : toNoteDto(note);
  }

  static async list(reader: NoteReader, query: ListNotesQuery): Promise<KeysetPage<NoteDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = noteFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toNoteDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }
}

function noteFilter(query: ListNotesQuery): NoteFilter {
  if (query.kind !== undefined && query.kind !== "credit" && query.kind !== "debit") {
    throw NoteError.invalidFilter(`unsupported kind ${String(query.kind)}`);
  }
  if (
    query.direction !== undefined &&
    query.direction !== "sale" &&
    query.direction !== "purchase"
  ) {
    throw NoteError.invalidFilter("direction must be sale or purchase");
  }
  const sourceInvoiceId = optionalText(query.sourceInvoiceId);
  return {
    ...(query.kind === undefined ? {} : { kind: query.kind }),
    ...(query.direction === undefined ? {} : { direction: query.direction as InvoiceDirection }),
    ...(sourceInvoiceId === null ? {} : { sourceInvoiceId }),
  };
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw NoteError.invalidFilter("sourceInvoiceId must be a non-empty string when present");
  }
  return value.trim();
}
