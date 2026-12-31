import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion del motor de tesoreria: objetivos ausentes y contratos de entrada. */
export class SettlementApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static targetNotFound(kind: string, id: string): SettlementApplicationError {
    return new SettlementApplicationError(
      `settlement target ${kind} ${id} was not found`,
      "SettlementTargetNotFoundError",
    );
  }

  static idTaken(kind: string, id: string): SettlementApplicationError {
    return new SettlementApplicationError(
      `settlement ${kind} id ${id} is already taken`,
      "SettlementIdTakenError",
    );
  }

  static invalidCommand(detail: string): SettlementApplicationError {
    return new SettlementApplicationError(
      `invalid settlement command: ${detail}`,
      "InvalidSettlementCommandError",
    );
  }

  static invalidQuery(detail: string): SettlementApplicationError {
    return new SettlementApplicationError(
      `invalid settlement query: ${detail}`,
      "InvalidSettlementQueryError",
    );
  }
}
