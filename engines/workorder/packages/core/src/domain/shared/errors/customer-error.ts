import { DomainError } from "./domain-error.js";

/** Errores de la referencia al cliente y su snapshot. */
export class CustomerError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalid(message = "customer needs a partyId and a snapshot name"): CustomerError {
    return new CustomerError(message, "InvalidCustomerError");
  }
}
