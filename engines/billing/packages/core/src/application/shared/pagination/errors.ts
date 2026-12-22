import { ApplicationError } from "../errors/application-error.js";

/** Errores de paginacion por keyset: limite o cursor mal formados. */
export class PaginationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidLimit(max: number): PaginationError {
    return new PaginationError(
      `limit must be an integer between 1 and ${max}`,
      "InvalidPageLimitError",
    );
  }

  static invalidCursor(): PaginationError {
    return new PaginationError(
      "cursor must be a non-empty string when present",
      "InvalidPageCursorError",
    );
  }
}
