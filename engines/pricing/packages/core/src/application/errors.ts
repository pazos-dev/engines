/** Raiz de los errores de aplicacion del motor de precios. */
export class ApplicationError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}

export type PricingApplicationErrorCode =
  | "INVALID_COMPANY_SCOPE"
  | "INVALID_COMMAND"
  | "INVALID_QUERY"
  | "PRICE_LIST_ALREADY_EXISTS"
  | "PRICE_LIST_NOT_FOUND"
  | "PRICE_ENTRY_ALREADY_EXISTS"
  | "PRICE_ENTRY_NOT_FOUND"
  | "OFFER_ALREADY_EXISTS"
  | "OFFER_NOT_FOUND"
  | "DEFAULT_CURRENCY_NOT_CONFIGURED"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "INVALID_IDEMPOTENCY_KEY"
  | "IDEMPOTENCY_RECORD_NOT_FOUND"
  | "INVALID_IDEMPOTENCY_RESULT";

/** Errores nombrados de comandos y consultas del motor de precios. */
export class PricingApplicationError extends ApplicationError {
  readonly code: PricingApplicationErrorCode;

  private constructor(code: PricingApplicationErrorCode, name: string, message: string) {
    super(message, name);
    this.code = code;
  }

  static invalidScope(
    message = "company scope needs a non-empty companyId",
  ): PricingApplicationError {
    return new PricingApplicationError(
      "INVALID_COMPANY_SCOPE",
      "InvalidCompanyScopeError",
      message,
    );
  }

  static invalidCommand(message: string): PricingApplicationError {
    return new PricingApplicationError("INVALID_COMMAND", "InvalidPricingCommandError", message);
  }

  static invalidQuery(message: string): PricingApplicationError {
    return new PricingApplicationError("INVALID_QUERY", "InvalidPricingQueryError", message);
  }

  static priceListAlreadyExists(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "PRICE_LIST_ALREADY_EXISTS",
      "PriceListAlreadyExistsError",
      `price list ${id} already exists`,
    );
  }

  static priceListNotFound(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "PRICE_LIST_NOT_FOUND",
      "PriceListNotFoundError",
      `price list ${id} was not found`,
    );
  }

  static priceEntryAlreadyExists(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "PRICE_ENTRY_ALREADY_EXISTS",
      "PriceEntryAlreadyExistsError",
      `price entry ${id} already exists`,
    );
  }

  static priceEntryNotFound(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "PRICE_ENTRY_NOT_FOUND",
      "PriceEntryNotFoundError",
      `price entry ${id} was not found`,
    );
  }

  static offerAlreadyExists(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "OFFER_ALREADY_EXISTS",
      "OfferAlreadyExistsError",
      `offer ${id} already exists`,
    );
  }

  static offerNotFound(id: string): PricingApplicationError {
    return new PricingApplicationError(
      "OFFER_NOT_FOUND",
      "OfferNotFoundError",
      `offer ${id} was not found`,
    );
  }

  static defaultCurrencyNotConfigured(companyId: string): PricingApplicationError {
    return new PricingApplicationError(
      "DEFAULT_CURRENCY_NOT_CONFIGURED",
      "DefaultCurrencyNotConfiguredError",
      `no default currency configured for company ${companyId}`,
    );
  }

  static idempotencyKeyConflict(operation: string): PricingApplicationError {
    return new PricingApplicationError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "IdempotencyKeyConflictError",
      `the idempotency key was already used with a different request for operation ${operation}`,
    );
  }

  static idempotencyInProgress(operation: string): PricingApplicationError {
    return new PricingApplicationError(
      "IDEMPOTENCY_IN_PROGRESS",
      "IdempotencyInProgressError",
      `the idempotency key for operation ${operation} is still in progress`,
    );
  }

  static invalidIdempotencyKey(): PricingApplicationError {
    return new PricingApplicationError(
      "INVALID_IDEMPOTENCY_KEY",
      "InvalidIdempotencyKeyError",
      "an idempotency key must be a non-empty string",
    );
  }

  static idempotencyRecordNotFound(operation: string): PricingApplicationError {
    return new PricingApplicationError(
      "IDEMPOTENCY_RECORD_NOT_FOUND",
      "IdempotencyRecordNotFoundError",
      `no in-progress idempotency record exists for operation ${operation}`,
    );
  }

  static invalidIdempotencyResult(detail: string): PricingApplicationError {
    return new PricingApplicationError(
      "INVALID_IDEMPOTENCY_RESULT",
      "InvalidIdempotencyResultError",
      `the stored idempotency result is invalid: ${detail}`,
    );
  }
}
