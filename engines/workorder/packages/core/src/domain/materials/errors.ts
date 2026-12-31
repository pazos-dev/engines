import { DomainError } from "../shared/errors/index.js";

/** Errores de materiales previstos y de hechos materiales. */
export class MaterialError extends DomainError {
  private constructor(message: string, name: string) {
    super(message, name);
  }

  static invalidId(message = "material fact id must be a non-empty string"): MaterialError {
    return new MaterialError(message, "InvalidMaterialFactIdError");
  }

  static invalidPlanned(
    message = "planned materials need distinct ref and unit pairs and a positive quantity",
  ): MaterialError {
    return new MaterialError(message, "InvalidPlannedMaterialError");
  }

  static invalidFact(
    message = "a material fact needs a known kind, ref, unit, positive quantity and actor",
  ): MaterialError {
    return new MaterialError(message, "InvalidMaterialFactError");
  }

  static returnExceedsConsumption(
    message = "a return cannot exceed the net recorded consumption",
  ): MaterialError {
    return new MaterialError(message, "ReturnExceedsConsumptionError");
  }
}
