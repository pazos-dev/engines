import { DomainError } from "../shared/index.js";

/** Errores de las series documentales y de su numeracion interna. */
export class DocumentSeriesError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(): DocumentSeriesError {
    return new DocumentSeriesError(
      "document series id must be a non-empty string",
      "InvalidDocumentSeriesIdError",
    );
  }

  static invalidType(value: unknown): DocumentSeriesError {
    return new DocumentSeriesError(
      `unsupported document series type ${String(value)}`,
      "InvalidDocumentSeriesTypeError",
    );
  }

  static invalidCode(): DocumentSeriesError {
    return new DocumentSeriesError(
      "document series code must be a non-empty string",
      "InvalidDocumentSeriesCodeError",
    );
  }

  static invalidNumbering(value: unknown): DocumentSeriesError {
    return new DocumentSeriesError(
      `unsupported document series numbering ${String(value)}`,
      "InvalidDocumentSeriesNumberingError",
    );
  }

  static invalidRange(detail: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `invalid document series range: ${detail}`,
      "InvalidDocumentSeriesRangeError",
    );
  }

  static invalidActive(): DocumentSeriesError {
    return new DocumentSeriesError(
      "document series active flag must be a boolean",
      "InvalidDocumentSeriesActiveError",
    );
  }

  static alreadyExists(id: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${id} already exists in this company`,
      "DocumentSeriesAlreadyExistsError",
    );
  }

  static codeTaken(documentType: string, seriesCode: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${seriesCode} for ${documentType} already exists in this company`,
      "DocumentSeriesCodeTakenError",
    );
  }

  static notFound(id: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${id} was not found`,
      "DocumentSeriesNotFoundError",
    );
  }

  static inactive(id: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${id} is inactive and cannot assign numbers`,
      "DocumentSeriesInactiveError",
    );
  }

  static externalNumberingUnsupported(id: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${id} uses external numbering and has no local counter`,
      "ExternalDocumentSeriesNumberingError",
    );
  }

  static exhausted(id: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${id} exhausted its numeric range`,
      "DocumentSeriesExhaustedError",
    );
  }

  static typeMismatch(seriesId: string, expected: string, actual: string): DocumentSeriesError {
    return new DocumentSeriesError(
      `document series ${seriesId} is ${actual} and cannot be used for ${expected}`,
      "DocumentSeriesTypeMismatchError",
    );
  }
}
