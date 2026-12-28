import { PaginationError } from "./errors.js";
import { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "./page.js";

/** Reglas de paginacion keyset de los listados CQRS. */
export class PaginationRules {
  private constructor() {}

  static readonly DEFAULT_LIMIT = PAGE_DEFAULT_LIMIT;
  static readonly MAX_LIMIT = PAGE_MAX_LIMIT;

  static limit(value: unknown): number {
    if (value === undefined) {
      return PaginationRules.DEFAULT_LIMIT;
    }
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > PaginationRules.MAX_LIMIT
    ) {
      throw PaginationError.invalidLimit(PaginationRules.MAX_LIMIT);
    }
    return value;
  }

  static cursor(value: unknown): string | null {
    if (value === undefined) {
      return null;
    }
    if (typeof value !== "string") {
      throw PaginationError.invalidCursor("cursor must be a non-empty string when present");
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      throw PaginationError.invalidCursor("cursor must be a non-empty string when present");
    }
    return trimmed;
  }

  static total(value: unknown): boolean {
    if (value === undefined) {
      return false;
    }
    if (typeof value !== "boolean") {
      throw PaginationError.invalidPage("total must be a boolean");
    }
    return value;
  }
}
