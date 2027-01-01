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

  static invalidReversal(
    message = "a return or rejection references a used or discarded fact of the same line, material and unit; other facts reference none",
  ): MaterialError {
    return new MaterialError(message, "InvalidMaterialReversalError");
  }

  static returnExceedsConsumption(
    message = "returns and rejections cannot exceed the consumption they reverse",
  ): MaterialError {
    return new MaterialError(message, "ReturnExceedsConsumptionError");
  }
}
