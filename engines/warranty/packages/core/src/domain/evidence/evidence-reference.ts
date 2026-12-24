import { EvidenceError } from "./errors.js";
import { EvidenceRules } from "./rules.js";
import type { EvidenceKind } from "./rules.js";

/** Props de una evidencia referenciada por documento opaco, sin binarios ni OCR. */
export interface EvidenceReferenceProps {
  readonly documentId: unknown;
  readonly kind: unknown;
  readonly description?: unknown;
  readonly addedAt: unknown;
  readonly actorId: unknown;
}

export interface EvidenceReferenceJSON {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt: string;
  readonly actorId: string;
}

/**
 * Asociacion auditable a un documento externo de Documents.
 * Conserva documento, tipo, descripcion, momento y actor con copias defensivas; no guarda archivos.
 */
export class EvidenceReference {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly #addedAt: Date;
  readonly actorId: string;

  private constructor(
    documentId: string,
    kind: EvidenceKind,
    description: string | undefined,
    addedAt: Date,
    actorId: string,
  ) {
    this.documentId = documentId;
    this.kind = kind;
    if (description !== undefined) {
      this.description = description;
    }
    this.#addedAt = addedAt;
    this.actorId = actorId;
    Object.freeze(this);
  }

  static create(props: EvidenceReferenceProps): EvidenceReference {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw EvidenceError.invalidReference("evidence reference props must be an object");
    }
    return new EvidenceReference(
      EvidenceRules.requireDocumentId(props.documentId),
      EvidenceRules.parseKind(props.kind),
      EvidenceRules.optionalDescription(props.description),
      EvidenceRules.parseAddedAt(props.addedAt),
      EvidenceRules.requireActorId(props.actorId),
    );
  }

  static from(value: unknown): EvidenceReference {
    if (value instanceof EvidenceReference) {
      return value;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw EvidenceError.invalidReference("evidence reference must be an object");
    }
    const candidate = value as Record<string, unknown>;
    return EvidenceReference.create({
      documentId: candidate.documentId,
      kind: candidate.kind,
      description: candidate.description,
      addedAt: candidate.addedAt,
      actorId: candidate.actorId,
    });
  }

  static fromJSON(value: unknown): EvidenceReference {
    return EvidenceReference.from(value);
  }

  get addedAt(): Date {
    return new Date(this.#addedAt.getTime());
  }

  equals(other: EvidenceReference): boolean {
    return (
      other instanceof EvidenceReference &&
      this.documentId === other.documentId &&
      this.kind === other.kind &&
      this.description === other.description &&
      this.#addedAt.getTime() === other.#addedAt.getTime() &&
      this.actorId === other.actorId
    );
  }

  toJSON(): EvidenceReferenceJSON {
    return {
      documentId: this.documentId,
      kind: this.kind,
      ...(this.description !== undefined ? { description: this.description } : {}),
      addedAt: this.#addedAt.toISOString(),
      actorId: this.actorId,
    };
  }
}
