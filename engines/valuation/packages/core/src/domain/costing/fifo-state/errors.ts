import { DomainError } from "../../shared/index.js";

/** Errores del estado agregado FIFO por articulo y deposito. */
export class FifoCostStateError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidState(message = "fifo cost state is invalid"): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoCostStateError");
  }

  static invalidEntry(message = "fifo cost state requires a CostEntry"): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoCostEntryError");
  }

  static invalidLayers(
    message = "fifo cost state layers must be a list of CostLayer",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoCostLayersError");
  }

  static unorderedLayers(
    message = "fifo cost state layers must be ordered by strictly ascending unique sequence",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "UnorderedFifoCostLayersError");
  }

  static duplicateEntry(entryId: string): FifoCostStateError {
    return new FifoCostStateError(
      `fifo cost state already has a layer for entry ${entryId}`,
      "DuplicateFifoLayerEntryError",
    );
  }

  static scopeMismatch(
    message = "cost entry article and warehouse must match the fifo cost state",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "FifoCostStateScopeMismatchError");
  }

  static currencyMismatch(
    message = "cost entry currency must match the fifo cost state currency",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "FifoCostStateCurrencyMismatchError");
  }

  static insufficientQuantity(
    message = "fifo cost state does not have enough stock for the requested quantity (DV2)",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "InsufficientFifoQuantityError");
  }

  static invalidQuantity(
    message = "fifo consumption quantity must be a Quantity",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoQuantityError");
  }

  static invalidEntryTarget(
    message = "fifo entry consumption target must be a CostEntryId",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoEntryTargetError");
  }

  static insufficientEntryQuantity(entryId: string): FifoCostStateError {
    return new FifoCostStateError(
      `fifo cost state does not have enough stock for entry ${entryId} (DV2)`,
      "InsufficientFifoEntryQuantityError",
    );
  }

  static invalidChunks(
    message = "fifo cost state chunks must be a list of cost layer chunks",
  ): FifoCostStateError {
    return new FifoCostStateError(message, "InvalidFifoCostChunksError");
  }
}
