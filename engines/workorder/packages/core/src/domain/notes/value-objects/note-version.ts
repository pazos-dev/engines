import { InstantRules } from "../../shared/rules/instant.js";
import { TextRules } from "../../shared/rules/text.js";
import type { NoteContentDto } from "../dto.js";
import { NoteError } from "../errors.js";

/** Contenido completo de una nota tal como quedo escrito, con su autor y su hora (S23). */
export class NoteVersion {
  readonly version: number;
  readonly text: string;
  /** Ids opacos de Documents. */
  readonly attachmentIds: readonly string[];
  readonly actorId: string;
  readonly #at: Date;

  constructor(version: number, dto: NoteContentDto) {
    const { attachmentIds = [] } = dto;
    const invalidAttachment = () => NoteError.invalidAttachment();
    if (!Array.isArray(attachmentIds)) throw invalidAttachment();
    this.version = version;
    this.text = TextRules.requireText(dto.text, () => NoteError.invalidText());
    // Array.from visita tambien los huecos, que asi se rechazan.
    this.attachmentIds = Object.freeze(
      Array.from(attachmentIds, (id) => TextRules.requireText(id, invalidAttachment)),
    );
    this.actorId = TextRules.requireText(dto.actorId, () => NoteError.invalidActor());
    this.#at = InstantRules.requireInstant(dto.at, () => NoteError.invalidInstant());
    Object.freeze(this);
  }

  get at(): Date {
    return new Date(this.#at.getTime());
  }
}
