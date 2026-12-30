import { DomainError } from "../errors/domain-error.js";

/** Errores de la paginacion keyset de los listados. */
export class PaginationError extends DomainError {
  static invalidLimit(max: number): PaginationError {
    return new PaginationError(
      `pagination limit must be an integer between 1 and ${max}`,
      "InvalidPageLimitError",
    );
  }

  static invalidCursor(message = "pagination cursor must be a non-empty string"): PaginationError {
    return new PaginationError(message, "InvalidPageCursorError");
  }
}
