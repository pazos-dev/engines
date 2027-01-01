import { DomainError } from "../shared/errors/index.js";

/** Errores de una entrada (cosa recibida) de la orden. */
export class ItemError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "item id must be a non-empty string"): ItemError {
    return new ItemError(message, "InvalidItemIdError");
  }

  static invalidKind(message = "item kind must be a non-empty string"): ItemError {
    return new ItemError(message, "InvalidItemKindError");
  }

  static invalidLabel(message = "item label must be a non-empty string"): ItemError {
    return new ItemError(message, "InvalidItemLabelError");
  }

  static invalidIdentifier(message = "item identifier needs a type and a value"): ItemError {
    return new ItemError(message, "InvalidItemIdentifierError");
  }

  static invalidAttribute(message = "item attributes must be non-empty strings"): ItemError {
    return new ItemError(message, "InvalidItemAttributeError");
  }
}
