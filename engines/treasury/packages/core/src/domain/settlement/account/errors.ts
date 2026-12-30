import { DomainError } from "../../shared/index.js";

/** Errores del agregado cuenta: tipo, moneda, estado y referencia contable opaca. */
export class AccountError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "account id must be a non-empty string"): AccountError {
    return new AccountError(message, "InvalidAccountIdError");
  }

  static invalidKind(message = "account kind must be cash or bank"): AccountError {
    return new AccountError(message, "InvalidAccountKindError");
  }

  static invalidCurrency(message = "account currency must be a Currency"): AccountError {
    return new AccountError(message, "InvalidAccountCurrencyError");
  }

  static invalidState(message = "account state must be active or closed"): AccountError {
    return new AccountError(message, "InvalidAccountStateError");
  }

  static invalidAccountingReference(
    message = "account accountingReference must be a non-empty string or null",
  ): AccountError {
    return new AccountError(message, "InvalidAccountAccountingReferenceError");
  }

  static alreadyClosed(accountId: string): AccountError {
    return new AccountError(`account ${accountId} is already closed`, "AccountAlreadyClosedError");
  }

  static closed(accountId: string): AccountError {
    return new AccountError(`account ${accountId} is closed`, "AccountClosedError");
  }

  static currencyMismatch(
    accountId: string,
    accountCurrencyCode: string,
    movementCurrencyCode: string,
  ): AccountError {
    return new AccountError(
      `account ${accountId} currency ${accountCurrencyCode} does not match movement currency ${movementCurrencyCode}`,
      "AccountCurrencyMismatchError",
    );
  }
}
