import { ApplicationError } from "../shared/index.js";

/** Errores de aplicacion del motor de valoracion: configuracion, estados y contratos de entrada. */
export class CostingApplicationError extends ApplicationError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static missingFunctionalCurrency(
    message = "no functional currency is configured for the company",
  ): CostingApplicationError {
    return new CostingApplicationError(message, "MissingFunctionalCurrencyError");
  }

  static functionalCurrencyConflict(current: string, next: string): CostingApplicationError {
    return new CostingApplicationError(
      `functional currency ${next} conflicts with existing cost states in ${current}`,
      "FunctionalCurrencyConflictError",
    );
  }

  static costMethodConflict(
    warehouseId: string,
    currentMethod: string,
    nextMethod: string,
  ): CostingApplicationError {
    return new CostingApplicationError(
      `cost method ${nextMethod} conflicts with existing stocked state ${currentMethod} for warehouse ${warehouseId}`,
      "CostMethodConflictError",
    );
  }

  static sourceReferenceConflict(kind: string, referenceId: string): CostingApplicationError {
    return new CostingApplicationError(
      `source reference ${kind}:${referenceId} was already recorded with a different payload`,
      "SourceReferenceConflictError",
    );
  }

  static costStateNotFound(articleId: string, warehouseId: string): CostingApplicationError {
    return new CostingApplicationError(
      `no cost state exists for article ${articleId} and warehouse ${warehouseId}`,
      "CostStateNotFoundError",
    );
  }

  static invalidCommand(detail: string): CostingApplicationError {
    return new CostingApplicationError(
      `invalid costing command: ${detail}`,
      "InvalidCostingCommandError",
    );
  }

  static invalidQuery(detail: string): CostingApplicationError {
    return new CostingApplicationError(
      `invalid costing query: ${detail}`,
      "InvalidCostingQueryError",
    );
  }
}
