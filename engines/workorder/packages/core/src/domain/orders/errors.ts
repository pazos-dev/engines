import { DomainError } from "../shared/errors/index.js";

/** Errores de la orden de trabajo. */
export class OrderError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "order id must be a non-empty string"): OrderError {
    return new OrderError(message, "InvalidOrderIdError");
  }

  static invalidNumber(message = "order number must be an integer from 1000"): OrderError {
    return new OrderError(message, "InvalidOrderNumberError");
  }

  static invalidStoredState(detail: string): OrderError {
    return new OrderError(`invalid stored order: ${detail}`, "InvalidStoredOrderError");
  }

  static invalidType(message = "order type must be customer or internal"): OrderError {
    return new OrderError(message, "InvalidOrderTypeError");
  }

  static invalidCustomer(
    message = "a customer order needs a customer and an internal one has none",
  ): OrderError {
    return new OrderError(message, "InvalidOrderCustomerError");
  }

  static intakeMismatch(message = "the intake belongs to another customer"): OrderError {
    return new OrderError(message, "OrderIntakeMismatchError");
  }

  static withoutItems(
    message = "an order without items needs a description and a place",
  ): OrderError {
    return new OrderError(message, "OrderWithoutItemsError");
  }

  static invalidText(message = "order description and place cannot be blank"): OrderError {
    return new OrderError(message, "InvalidOrderTextError");
  }

  static invalidActor(message = "actorId must be a non-empty string"): OrderError {
    return new OrderError(message, "InvalidOrderActorError");
  }

  static invalidInstant(message = "order instants must be valid and ordered"): OrderError {
    return new OrderError(message, "InvalidOrderInstantError");
  }

  static promisedBeforeOpening(
    message = "the promised delivery cannot be earlier than the opening",
  ): OrderError {
    return new OrderError(message, "OrderPromisedBeforeOpeningError");
  }

  static reasonRequired(message = "rescheduling needs a reason"): OrderError {
    return new OrderError(message, "OrderReasonError");
  }

  static duplicateItem(message = "item ids must be unique in the order"): OrderError {
    return new OrderError(message, "DuplicateOrderItemError");
  }

  static unknownItem(message = "a line refers to an item the order does not have"): OrderError {
    return new OrderError(message, "UnknownOrderItemError");
  }

  static duplicateLine(message = "line ids must be unique in the order"): OrderError {
    return new OrderError(message, "DuplicateOrderLineError");
  }

  static unknownLine(message = "order has no line with that id"): OrderError {
    return new OrderError(message, "UnknownOrderLineError");
  }

  static invalidLine(message = "a line update must return the same line"): OrderError {
    return new OrderError(message, "InvalidOrderLineError");
  }

  static staleRevision(expected: number, current: number): OrderError {
    return new OrderError(
      `expected order revision ${expected} but it is ${current}`,
      "StaleOrderRevisionError",
    );
  }

  static duplicateOutput(message = "output ids must be unique in the order"): OrderError {
    return new OrderError(message, "DuplicateOrderOutputError");
  }

  static unknownOutput(message = "order has no output with that id"): OrderError {
    return new OrderError(message, "UnknownOrderOutputError");
  }

  static invalidTarget(message = "a thing is an item or an output of the order"): OrderError {
    return new OrderError(message, "InvalidOrderTargetError");
  }

  static selfOrigin(message = "an item cannot come from the same order"): OrderError {
    return new OrderError(message, "InvalidOutputOriginError");
  }

  static destinationNotAllowed(
    message = "internal orders have no customer to return to or retain from",
  ): OrderError {
    return new OrderError(message, "DestinationNotAllowedError");
  }

  static outputAlreadyStocked(message = "the output already went to stock"): OrderError {
    return new OrderError(message, "OutputAlreadyStockedError");
  }

  static closed(message = "a closed order accepts no work changes"): OrderError {
    return new OrderError(message, "OrderClosedError");
  }

  static notClosed(message = "the order is not closed"): OrderError {
    return new OrderError(message, "OrderNotClosedError");
  }

  static notFinished(message = "only a done or cancelled order closes"): OrderError {
    return new OrderError(message, "OrderNotFinishedError");
  }

  static openTimers(message = "every timer must be stopped before closing"): OrderError {
    return new OrderError(message, "OpenTimersError");
  }

  static pendingDestination(
    message = "every item and output needs a destination before closing",
  ): OrderError {
    return new OrderError(message, "PendingDestinationError");
  }

  static missingOutput(message = "what the shop keeps must leave as an output"): OrderError {
    return new OrderError(message, "MissingOutputError");
  }

  static handoverNotAllowed(message = "only customer orders are handed over"): OrderError {
    return new OrderError(message, "HandoverNotAllowedError");
  }

  static invalidHandover(
    message = "a handover needs distinct things, a receiver and an id",
  ): OrderError {
    return new OrderError(message, "InvalidHandoverError");
  }

  static notReturnable(
    message = "only things returned to the customer are handed over",
  ): OrderError {
    return new OrderError(message, "NotReturnableError");
  }

  static alreadyHandedOver(message = "the thing was already handed over"): OrderError {
    return new OrderError(message, "AlreadyHandedOverError");
  }

  static thingOut(message = "the thing was handed over: record its re-entry first"): OrderError {
    return new OrderError(message, "ThingNotReenteredError");
  }

  static thingNotOut(message = "only a handed over thing re-enters"): OrderError {
    return new OrderError(message, "ThingNotOutError");
  }

  static invalidReentry(
    message = "a re-entry needs distinct things, who brought them and an id",
  ): OrderError {
    return new OrderError(message, "InvalidReentryError");
  }

  static originalNotClosed(message = "a rework links to a closed order"): OrderError {
    return new OrderError(message, "OriginalOrderNotClosedError");
  }

  static originalMismatch(message = "the original order belongs to another customer"): OrderError {
    return new OrderError(message, "OriginalOrderMismatchError");
  }
}
