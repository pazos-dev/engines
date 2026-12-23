import { DomainError } from "../shared/index.js";

/** Errores del hecho contable durable, su mapeo por empresa y sus transiciones. */
export class IntegrationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidFactId(): IntegrationError {
    return new IntegrationError(
      "posting factId must be a non-empty string",
      "InvalidPostingFactIdError",
    );
  }

  static invalidDocumentId(): IntegrationError {
    return new IntegrationError(
      "posting documentId must be a non-empty string",
      "InvalidPostingDocumentIdError",
    );
  }

  static invalidFactIdentity(factId: string, expected: string): IntegrationError {
    return new IntegrationError(
      `posting factId ${JSON.stringify(factId)} must equal ${JSON.stringify(expected)}`,
      "InvalidPostingFactIdentityError",
    );
  }

  static invalidDocumentKind(value?: unknown): IntegrationError {
    return new IntegrationError(
      value === undefined
        ? "unsupported posting document kind"
        : `unsupported posting document kind ${String(value)}`,
      "InvalidPostingDocumentKindError",
    );
  }

  static invalidStatus(value?: unknown): IntegrationError {
    return new IntegrationError(
      value === undefined
        ? "unsupported posting status"
        : `unsupported posting status ${String(value)}`,
      "InvalidPostingStatusError",
    );
  }

  static invalidAccountingDate(): IntegrationError {
    return new IntegrationError(
      "posting accountingDate must be a valid YYYY-MM-DD date",
      "InvalidPostingAccountingDateError",
    );
  }

  static invalidCurrency(): IntegrationError {
    return new IntegrationError(
      "posting currency must be a Currency",
      "InvalidPostingCurrencyError",
    );
  }

  static invalidDescription(): IntegrationError {
    return new IntegrationError(
      "posting description must be a non-empty string",
      "InvalidPostingDescriptionError",
    );
  }

  static invalidLine(detail: string): IntegrationError {
    return new IntegrationError(`invalid posting line: ${detail}`, "InvalidPostingLineError");
  }

  static invalidJob(detail: string): IntegrationError {
    return new IntegrationError(`invalid posting job: ${detail}`, "InvalidPostingJobError");
  }

  static unbalanced(currencyCode: string, debit: bigint, credit: bigint): IntegrationError {
    return new IntegrationError(
      `posting lines do not balance in ${currencyCode}: debit ${debit.toString()} and credit ${credit.toString()}`,
      "UnbalancedPostingJobError",
    );
  }

  static invalidTransition(factId: string, from: string, to: string): IntegrationError {
    return new IntegrationError(
      `posting job ${factId} cannot transition from ${from} to ${to}`,
      "InvalidPostingTransitionError",
    );
  }

  static entryConflict(factId: string, current: string, requested: string): IntegrationError {
    return new IntegrationError(
      `posting job ${factId} is already posted with entry ${current}, not ${requested}`,
      "PostingEntryConflictError",
    );
  }

  static jobNotFound(factId: string): IntegrationError {
    return new IntegrationError(
      `posting job ${factId} was not found in this company`,
      "PostingJobNotFoundError",
    );
  }

  static jobAlreadyExists(factId: string): IntegrationError {
    return new IntegrationError(
      `posting job ${factId} already exists in this company`,
      "PostingJobAlreadyExistsError",
    );
  }

  static invalidEntryId(): IntegrationError {
    return new IntegrationError(
      "posting entryId must be a non-empty string",
      "InvalidPostingEntryIdError",
    );
  }

  static invalidFailure(detail: string): IntegrationError {
    return new IntegrationError(`invalid posting failure: ${detail}`, "InvalidPostingFailureError");
  }

  static invalidMapping(detail: string): IntegrationError {
    return new IntegrationError(
      `invalid accounting mapping: ${detail}`,
      "InvalidAccountingMappingError",
    );
  }

  static accountingMappingIncomplete(detail: string): IntegrationError {
    return new IntegrationError(detail, "AccountingMappingIncompleteError");
  }
}
