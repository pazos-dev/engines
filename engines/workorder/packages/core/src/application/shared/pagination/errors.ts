import { ApplicationError } from "../errors/index.js";

export type PaginationErrorCode = "INVALID_PAGE_LIMIT" | "INVALID_PAGE_CURSOR";

/** Errores de paginacion por keyset: limite o cursor mal formados. */
export class PaginationError extends ApplicationError {
  readonly code: PaginationErrorCode;

  private constructor(code: PaginationErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static invalidLimit(max: number): PaginationError {
    return new PaginationError(
      "INVALID_PAGE_LIMIT",
      "InvalidPageLimitError",
      `limit must be an integer between 1 and ${max}`,
    );
  }

  static invalidCursor(): PaginationError {
    return new PaginationError(
      "INVALID_PAGE_CURSOR",
      "InvalidPageCursorError",
      "cursor is not a page token of this company and filter",
    );
  }
}
