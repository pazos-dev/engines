import { InvalidServiceError } from "./serviceErrors.js";
import ServiceRules from "./serviceRules.js";
import ServiceVariant, { type ServiceTargetValue } from "./serviceVariant.js";

/** Precondiciones del servicio, sus variantes y el equipo que consulta la variante. */
export default class ServiceGuard {
  static validId(id: string): void {
    if (!ServiceRules.isNonEmptyText(id)) {
      throw new InvalidServiceError("el id no puede estar vacío");
    }
  }

  static validName(name: string): void {
    if (!ServiceRules.isNonEmptyText(name)) {
      throw new InvalidServiceError("el nombre no puede estar vacío");
    }
  }

  static validCategoryId(categoryId: string | null): void {
    if (categoryId !== null && !ServiceRules.isNonEmptyText(categoryId)) {
      throw new InvalidServiceError("la categoría no puede estar vacía");
    }
  }

  static validEstimatedTimeMin(estimatedTimeMin: number | null): void {
    if (estimatedTimeMin !== null && !ServiceRules.isPositiveInteger(estimatedTimeMin)) {
      throw new InvalidServiceError("el tiempo estimado debe ser un entero positivo");
    }
  }

  static validVariants(variants: readonly ServiceVariant[]): void {
    if (!Array.isArray(variants)) {
      throw new InvalidServiceError("las variantes deben ser una lista");
    }

    const signatures = new Set<string>();

    for (const variant of variants) {
      if (!(variant instanceof ServiceVariant)) {
        throw new InvalidServiceError("cada variante debe ser un ServiceVariant");
      }

      if (signatures.has(variant.signature)) {
        throw new InvalidServiceError(
          `el objetivo de la variante ${variant.id} está repetido en el servicio`,
        );
      }

      signatures.add(variant.signature);
    }
  }

  static validIdList(ids: readonly string[], label: string): void {
    if (!Array.isArray(ids)) {
      throw new InvalidServiceError(`${label} debe ser una lista`);
    }

    for (const id of ids) {
      if (!ServiceRules.isNonEmptyText(id)) {
        throw new InvalidServiceError(`los ids de ${label} no pueden estar vacíos`);
      }
    }
  }

  static validTarget(target: readonly ServiceTargetValue[]): void {
    if (!Array.isArray(target)) {
      throw new InvalidServiceError("el objetivo debe ser una lista");
    }

    const attributes = new Set<string>();

    for (const pair of target) {
      const attributeId: unknown = pair?.attributeId;
      const value: unknown = pair?.value;

      if (typeof attributeId !== "string" || typeof value !== "string") {
        throw new InvalidServiceError(
          "cada par debe traer el id del atributo y el valor como texto",
        );
      }

      if (!ServiceRules.isNonEmptyText(attributeId)) {
        throw new InvalidServiceError("el id del atributo no puede estar vacío");
      }

      if (!ServiceRules.isNonEmptyText(value)) {
        throw new InvalidServiceError("el valor no puede estar vacío");
      }

      if (attributes.has(attributeId)) {
        throw new InvalidServiceError(`el atributo ${attributeId} está repetido en el objetivo`);
      }

      attributes.add(attributeId);
    }
  }

  static validVariantTarget(target: readonly ServiceTargetValue[]): void {
    ServiceGuard.validTarget(target);

    if (target.length === 0) {
      throw new InvalidServiceError("el objetivo de la variante no puede estar vacío");
    }
  }
}
