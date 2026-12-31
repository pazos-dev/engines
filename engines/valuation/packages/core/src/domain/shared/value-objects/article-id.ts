import { ArticleIdError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

/** Identificador opaco de un articulo; no se interpreta ni normaliza. */
export class ArticleId {
  readonly value: string;

  private constructor(value: string) {
    this.value = value;
    Object.freeze(this);
  }

  static from(value: unknown): ArticleId {
    if (!TextRules.isNonEmptyText(value)) {
      throw ArticleIdError.invalid();
    }
    return new ArticleId(value);
  }

  equals(other: ArticleId): boolean {
    return other instanceof ArticleId && other.value === this.value;
  }

  toJSON(): string {
    return this.value;
  }
}
