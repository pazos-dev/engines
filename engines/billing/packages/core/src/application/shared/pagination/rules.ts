import { PaginationError } from "./errors.js";

/** Reglas de paginacion keyset de los listados CQRS. */
export class PaginationRules {
  private constructor() {}

  static readonly MAX_LIMIT = 100;

  static limit(value: unknown): number {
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
    return value.trim();
  }
}
