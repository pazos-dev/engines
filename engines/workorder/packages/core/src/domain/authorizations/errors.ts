import { DomainError } from "../shared/errors/index.js";

/** Errores de las autorizaciones de alcance. */
export class AuthorizationError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "authorization id must be a non-empty string"): AuthorizationError {
    return new AuthorizationError(message, "InvalidAuthorizationIdError");
  }

  static invalid(
    message = "a customer decision needs a known outcome, who decided, a channel and an actor",
  ): AuthorizationError {
    return new AuthorizationError(message, "InvalidAuthorizationError");
  }

  static invalidLines(
    message = "a decision needs distinct lines, each with its revision",
  ): AuthorizationError {
    return new AuthorizationError(message, "InvalidAuthorizationLinesError");
  }

  static invalidInstant(message = "a decision needs a valid instant"): AuthorizationError {
    return new AuthorizationError(message, "InvalidAuthorizationInstantError");
  }

  static reasonRequired(message = "a rejection needs a reason"): AuthorizationError {
    return new AuthorizationError(message, "AuthorizationReasonError");
  }

  static staleLineRevision(expected: number, current: number): AuthorizationError {
    return new AuthorizationError(
      `the decision is about line revision ${expected} but it is ${current}`,
      "StaleLineRevisionError",
    );
  }

  static internalOrder(
    message = "an internal order accepts no external decision",
  ): AuthorizationError {
    return new AuthorizationError(message, "InternalOrderDecisionError");
  }

  static orderMismatch(message = "the decision belongs to another order"): AuthorizationError {
    return new AuthorizationError(message, "AuthorizationOrderMismatchError");
  }
}
