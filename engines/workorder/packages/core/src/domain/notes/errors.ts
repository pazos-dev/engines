import { DomainError } from "../shared/errors/index.js";

/** Errores de notas y diagnosticos. */
export class NoteError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "note id must be a non-empty string"): NoteError {
    return new NoteError(message, "InvalidNoteIdError");
  }

  static invalidKind(message = "note kind must be note or diagnosis"): NoteError {
    return new NoteError(message, "InvalidNoteKindError");
  }

  static invalidTarget(message = "a note targets a line or an item, not both"): NoteError {
    return new NoteError(message, "InvalidNoteTargetError");
  }

  static invalidText(message = "note text cannot be blank"): NoteError {
    return new NoteError(message, "InvalidNoteTextError");
  }

  static invalidAttachment(message = "attachment ids must be non-empty strings"): NoteError {
    return new NoteError(message, "InvalidNoteAttachmentError");
  }

  static invalidActor(message = "actorId must be a non-empty string"): NoteError {
    return new NoteError(message, "InvalidNoteActorError");
  }

  static invalidInstant(message = "note instants must be valid"): NoteError {
    return new NoteError(message, "InvalidNoteInstantError");
  }

  static staleVersion(expected: number, current: number): NoteError {
    return new NoteError(
      `expected note version ${expected} but it is ${current}`,
      "StaleNoteVersionError",
    );
  }

  /** El repositorio rechazo el agregado y no informa la version que gano. */
  static lostAppend(expected: number): NoteError {
    return new NoteError(`note version ${expected} is no longer current`, "StaleNoteVersionError");
  }
}
