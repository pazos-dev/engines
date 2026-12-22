import type { IssueNoteDto, NoteDto } from "./dto.js";
import { issueNote } from "./note-issuance.js";
import type { NoteIssuanceContext } from "./ports.js";

/** Comandos CQRS de emision de notas de credito y debito sobre comprobantes emitidos. */
export class NoteCommands {
  private constructor() {}

  static issueCreditNote(context: NoteIssuanceContext, dto: IssueNoteDto): Promise<NoteDto> {
    return issueNote(context, "credit", dto);
  }

  static issueDebitNote(context: NoteIssuanceContext, dto: IssueNoteDto): Promise<NoteDto> {
    return issueNote(context, "debit", dto);
  }
}
