import { InvalidServiceError } from "./serviceErrors.js";
import type { default as ServiceVariant, ServiceTargetValue } from "./serviceVariant.js";

/** Precondiciones del servicio, sus variantes y el equipo que consulta la variante. */
export default class ServiceGuard {
  static validId(id: string): void {
    // El tipo se comprueba en runtime: un llamador sin tipos puede mandar `null`.
    if (typeof id !== "string" || id.trim() === "") {
      throw new InvalidServiceError("el id no puede estar vacío");
    }
  }

  static validName(name: string): void {
    if (typeof name !== "string" || name.trim() === "") {
      throw new InvalidServiceError("el nombre no puede estar vacío");
    }
  }

  static validCategoryId(categoryId: string | null): void {
    if (categoryId !== null && (typeof categoryId !== "string" || categoryId.trim() === "")) {
      throw new InvalidServiceError("la categoría no puede estar vacía");
    }
  }

  static validEstimatedTimeMin(estimatedTimeMin: number | null): void {
    if (
      estimatedTimeMin !== null &&
      (typeof estimatedTimeMin !== "number" ||
        !Number.isInteger(estimatedTimeMin) ||
        estimatedTimeMin <= 0)
    ) {
      throw new InvalidServiceError("el tiempo estimado debe ser un entero positivo");
    }
  }

  static validVariants(variants: readonly ServiceVariant[]): void {
    if (!Array.isArray(variants)) {
      throw new InvalidServiceError("las variantes deben ser una lista");
    }
  }

  static validIdList(ids: readonly string[], label: string): void {
    if (!Array.isArray(ids)) {
      throw new InvalidServiceError(`${label} debe ser una lista`);
    }

    for (const id of ids) {
      if (typeof id !== "string" || id.trim() === "") {
        throw new InvalidServiceError(`los ids de ${label} no pueden estar vacíos`);
      }
    }
  }

  /**
   * El objetivo o el equipo: pares con forma, sin valores vacíos y un solo valor
   * por atributo.
   *
   * Un equipo lleva un solo valor por atributo, así que el mismo atributo dos
   * veces no describe ningún equipo y se rechaza. El valor se mira recortado
   * porque un valor en blanco no exige nada.
   */
  static validTarget(target: readonly ServiceTargetValue[]): void {
    if (!Array.isArray(target)) {
      throw new InvalidServiceError("el objetivo debe ser una lista");
    }

    const attributes = new Set<string>();

    for (const pair of target) {
      if (typeof pair?.attributeId !== "string" || typeof pair.value !== "string") {
        throw new InvalidServiceError(
          "cada par debe traer el id del atributo y el valor como texto",
        );
      }

      if (pair.attributeId.trim() === "") {
        throw new InvalidServiceError("el id del atributo no puede estar vacío");
      }

      if (pair.value.trim() === "") {
        throw new InvalidServiceError("el valor no puede estar vacío");
      }

      if (attributes.has(pair.attributeId)) {
        throw new InvalidServiceError(
          `el atributo ${pair.attributeId} está repetido en el objetivo`,
        );
      }

      attributes.add(pair.attributeId);
    }
  }

  static validVariantTarget(target: readonly ServiceTargetValue[]): void {
    ServiceGuard.validTarget(target);

    if (target.length === 0) {
      throw new InvalidServiceError("el objetivo de la variante no puede estar vacío");
    }
  }
}
