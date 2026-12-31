import { PaginationError } from "./errors.js";
import { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT } from "./page.js";

/** Reglas de paginacion keyset de los listados. */
export class PaginationRules {
  private constructor() {}

  static readonly DEFAULT_LIMIT = PAGE_DEFAULT_LIMIT;
  static readonly MAX_LIMIT = PAGE_MAX_LIMIT;

  static limit(value: unknown = PaginationRules.DEFAULT_LIMIT): number {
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
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value !== "string" || value.trim() === "") {
      throw PaginationError.invalidCursor();
    }
    return value;
  }
}
