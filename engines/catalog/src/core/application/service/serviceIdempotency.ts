import type Service from "../../domain/service/service.js";
import type { ServiceTargetValue } from "../../domain/service/serviceVariant.js";
import type { ServiceVariantInput, UpdateServiceInput } from "./serviceCommands.js";

/** Un par del objetivo como par comparable, sin plegar. */
type TargetPair = [attributeId: string, value: string];

const byText = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

const byTargetPair = (left: TargetPair, right: TargetPair): number => {
  const byAttribute = byText(left[0], right[0]);

  return byAttribute === 0 ? byText(left[1], right[1]) : byAttribute;
};

/** El objetivo crudo ordenado por atributo y valor; el orden de los pares no importa. */
const rawTargetKey = (target: readonly ServiceTargetValue[]): string =>
  JSON.stringify(
    target.map(({ attributeId, value }): TargetPair => [attributeId, value]).toSorted(byTargetPair),
  );

const sameOrderedIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index]);

const sameServiceFields = (stored: Service, candidate: Service): boolean =>
  stored.name === candidate.name &&
  stored.categoryId === candidate.categoryId &&
  stored.estimatedTimeMin === candidate.estimatedTimeMin &&
  sameOrderedIds(stored.spareCategoryIds, candidate.spareCategoryIds) &&
  sameOrderedIds(stored.sparePartIds, candidate.sparePartIds);

/**
 * Indica si el servicio guardado representa el mismo contenido que el candidato.
 * El id de variante solo cuenta si el llamador lo informó; los valores crudos del
 * objetivo se comparan tal cual y el orden de los pares no importa.
 */
export const representsSameService = (
  stored: Service,
  candidate: Service,
  informedVariantIds: readonly (string | undefined)[],
): boolean => {
  if (
    !sameServiceFields(stored, candidate) ||
    stored.variants.length !== candidate.variants.length
  ) {
    return false;
  }

  return candidate.variants.every((variant, index) => {
    const storedVariant = stored.variants.find(
      (storedOne) => storedOne.signature === variant.signature,
    );
    const informedId = informedVariantIds[index];

    return (
      storedVariant !== undefined &&
      storedVariant.name === variant.name &&
      storedVariant.estimatedTimeMin === variant.estimatedTimeMin &&
      rawTargetKey(storedVariant.target) === rawTargetKey(variant.target) &&
      (informedId === undefined || storedVariant.id === variant.id)
    );
  });
};

/** Los ids de variante que informó el llamador, alineados a las variantes pedidas. */
export const informedVariantIdsOf = (
  variants: readonly ServiceVariantInput[] | undefined,
): readonly (string | undefined)[] =>
  Array.isArray(variants) ? variants.map((variant) => variant?.id) : [];

/** Un objeto se copia; cualquier otra forma se pasa igual para que el guard la juzgue. */
const isEntry = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const copiedList = (ids: readonly string[]): readonly string[] =>
  Array.isArray(ids) ? [...ids] : ids;

const copiedTarget = (target: readonly ServiceTargetValue[]): readonly ServiceTargetValue[] =>
  Array.isArray(target)
    ? target.map((pair) =>
        isEntry(pair) ? { attributeId: pair.attributeId, value: pair.value } : pair,
      )
    : target;

const copiedVariant = (variant: ServiceVariantInput): ServiceVariantInput => {
  if (!isEntry(variant)) {
    return variant;
  }

  return {
    ...(variant.id === undefined ? {} : { id: variant.id }),
    name: variant.name,
    target: copiedTarget(variant.target),
    ...(variant.estimatedTimeMin === undefined
      ? {}
      : { estimatedTimeMin: variant.estimatedTimeMin }),
  };
};

const copiedVariants = (
  variants: readonly ServiceVariantInput[],
): readonly ServiceVariantInput[] =>
  Array.isArray(variants) ? variants.map(copiedVariant) : variants;

/**
 * Copia la entrada de una actualización antes de la primera espera.
 *
 * Tolerar formas inválidas no reemplaza al guard: `null` o una lista que no es
 * lista llegan intactos y el dominio los rechaza después.
 */
export const copyServiceUpdateInput = (input: UpdateServiceInput): UpdateServiceInput => ({
  ...(input.name === undefined ? {} : { name: input.name }),
  ...(input.categoryId === undefined ? {} : { categoryId: input.categoryId }),
  ...(input.estimatedTimeMin === undefined ? {} : { estimatedTimeMin: input.estimatedTimeMin }),
  ...(input.variants === undefined ? {} : { variants: copiedVariants(input.variants) }),
  ...(input.spareCategoryIds === undefined
    ? {}
    : { spareCategoryIds: copiedList(input.spareCategoryIds) }),
  ...(input.sparePartIds === undefined ? {} : { sparePartIds: copiedList(input.sparePartIds) }),
});
