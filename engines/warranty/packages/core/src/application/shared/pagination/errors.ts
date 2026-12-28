import { ApplicationError } from "../errors/application-error.js";

export type PaginationErrorCode =
  "INVALID_PAGE_LIMIT" | "INVALID_PAGE_CURSOR" | "INVALID_PAGE_REQUEST";

/** Errores de paginacion por keyset: limite, cursor o solicitud mal formados. */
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

  static invalidCursor(detail = "cursor must be a valid base64url page token"): PaginationError {
    return new PaginationError("INVALID_PAGE_CURSOR", "InvalidPageCursorError", detail);
  }

  static invalidPage(detail: string): PaginationError {
    return new PaginationError(
      "INVALID_PAGE_REQUEST",
      "InvalidPageRequestError",
      `invalid page request: ${detail}`,
    );
  }
}
