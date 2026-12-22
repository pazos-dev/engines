import { DomainError } from "../shared/index.js";

/** Errores del registro fiscal independiente, su numeracion externa y su evidencia. */
export class FiscalError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidOperationId(detail = "operationId must be a non-empty string"): FiscalError {
    return new FiscalError(
      `fiscal operation id is invalid: ${detail}`,
      "InvalidFiscalOperationIdError",
    );
  }

  static invalidDocumentId(detail = "documentId must be a non-empty string"): FiscalError {
    return new FiscalError(
      `fiscal document id is invalid: ${detail}`,
      "InvalidFiscalDocumentIdError",
    );
  }

  static invalidDocumentKind(value?: unknown): FiscalError {
    return new FiscalError(
      value === undefined
        ? "unsupported fiscal document kind"
        : `unsupported fiscal document kind ${String(value)}`,
      "InvalidFiscalDocumentKindError",
    );
  }

  static invalidStatus(value?: unknown): FiscalError {
    return new FiscalError(
      value === undefined
        ? "unsupported fiscal operation status"
        : `unsupported fiscal operation status ${String(value)}`,
      "InvalidFiscalStatusError",
    );
  }

  static invalidOperation(detail: string): FiscalError {
    return new FiscalError(`invalid fiscal operation: ${detail}`, "InvalidFiscalOperationError");
  }

  static invalidAttempts(): FiscalError {
    return new FiscalError(
      "fiscal operation attempts must be a non-negative integer",
      "InvalidFiscalAttemptsError",
    );
  }

  static invalidAuthorizationCode(): FiscalError {
    return new FiscalError(
      "fiscal authorizationCode must be a non-empty string",
      "InvalidFiscalAuthorizationCodeError",
    );
  }

  static invalidAuthorizedAt(): FiscalError {
    return new FiscalError(
      "fiscal authorizedAt must be a valid Date",
      "InvalidFiscalAuthorizedAtError",
    );
  }

  static invalidFiscalNumber(): FiscalError {
    return new FiscalError(
      "fiscal number must be an integer between 1 and 999999999",
      "InvalidFiscalNumberError",
    );
  }

  static invalidRejectionReason(): FiscalError {
    return new FiscalError(
      "fiscal rejection reason must be a non-empty string",
      "InvalidFiscalRejectionReasonError",
    );
  }

  static invalidRejectionCode(): FiscalError {
    return new FiscalError(
      "fiscal rejection code must be a non-empty string when present",
      "InvalidFiscalRejectionCodeError",
    );
  }

  static invalidEvidence(detail: string): FiscalError {
    return new FiscalError(`invalid fiscal evidence: ${detail}`, "InvalidFiscalEvidenceError");
  }

  static invalidTransition(operationId: string, from: string, to: string): FiscalError {
    return new FiscalError(
      `fiscal operation ${operationId} cannot transition from ${from} to ${to}`,
      "InvalidFiscalTransitionError",
    );
  }

  static resultConflict(operationId: string, status: string): FiscalError {
    return new FiscalError(
      `fiscal operation ${operationId} already recorded a different ${status} result`,
      "FiscalResultConflictError",
    );
  }

  static numberConflict(documentId: string, expected: number, received: number): FiscalError {
    return new FiscalError(
      `fiscal document ${documentId} keeps internal number ${String(expected)}; adapter returned ${String(received)}`,
      "FiscalNumberConflictError",
    );
  }

  static numberRequired(documentId: string): FiscalError {
    return new FiscalError(
      `fiscal document ${documentId} uses external numbering and requires an authorization number`,
      "FiscalNumberRequiredError",
    );
  }

  static duplicateNumber(documentId: string, number: number): FiscalError {
    return new FiscalError(
      `fiscal document ${documentId} cannot use number ${String(number)} because it already exists in this series`,
      "FiscalDuplicateNumberError",
    );
  }

  static numberingConflict(documentId: string, detail: string): FiscalError {
    return new FiscalError(
      `fiscal document ${documentId} numbering conflict: ${detail}`,
      "FiscalNumberingConflictError",
    );
  }

  static documentNotFound(documentId: string): FiscalError {
    return new FiscalError(
      `fiscal document ${documentId} was not found in this company`,
      "FiscalDocumentNotFoundError",
    );
  }

  static notFound(operationId: string): FiscalError {
    return new FiscalError(
      `fiscal operation ${operationId} was not found in this company`,
      "FiscalOperationNotFoundError",
    );
  }

  static alreadyExists(operationId: string): FiscalError {
    return new FiscalError(
      `fiscal operation ${operationId} already exists in this company`,
      "FiscalOperationAlreadyExistsError",
    );
  }

  static invalidSetting(detail: string): FiscalError {
    return new FiscalError(`invalid fiscal setting: ${detail}`, "InvalidFiscalSettingError");
  }

  static invalidFilter(detail: string): FiscalError {
    return new FiscalError(`invalid fiscal filter: ${detail}`, "InvalidFiscalFilterError");
  }

  static invalidPortResult(detail: string): FiscalError {
    return new FiscalError(
      `invalid fiscal adapter result: ${detail}`,
      "InvalidFiscalPortResultError",
    );
  }
}
