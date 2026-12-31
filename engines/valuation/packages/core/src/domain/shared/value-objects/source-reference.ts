import { SourceReferenceError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

export const SOURCE_REFERENCE_KINDS = Object.freeze(["purchase", "movement", "manual"] as const);

export type SourceReferenceKind = (typeof SOURCE_REFERENCE_KINDS)[number];

export interface SourceReferenceProps {
  readonly kind: unknown;
  readonly referenceId: unknown;
}

export interface SourceReferenceJSON {
  readonly kind: SourceReferenceKind;
  readonly referenceId: string;
}

/** Referencia opaca al documento o movimiento que origino el costo; no se interpreta. */
export class SourceReference {
  readonly kind: SourceReferenceKind;
  readonly referenceId: string;

  private constructor(kind: SourceReferenceKind, referenceId: string) {
    this.kind = kind;
    this.referenceId = referenceId;
    Object.freeze(this);
  }

  static create(props: SourceReferenceProps): SourceReference {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw SourceReferenceError.invalid();
    }
    if (!isSourceReferenceKind(props.kind)) {
      throw SourceReferenceError.invalidKind();
    }
    if (!TextRules.isNonEmptyText(props.referenceId)) {
      throw SourceReferenceError.invalidReferenceId();
    }
    return new SourceReference(props.kind, props.referenceId);
  }

  equals(other: SourceReference): boolean {
    return (
      other instanceof SourceReference &&
      this.kind === other.kind &&
      this.referenceId === other.referenceId
    );
  }

  toJSON(): SourceReferenceJSON {
    return { kind: this.kind, referenceId: this.referenceId };
  }
}

function isSourceReferenceKind(value: unknown): value is SourceReferenceKind {
  return value === "purchase" || value === "movement" || value === "manual";
}
