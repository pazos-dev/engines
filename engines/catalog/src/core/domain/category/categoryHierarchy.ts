import { InvalidCategoryError } from "./categoryErrors.js";

/** Nodo mínimo de la cadena que necesita la regla pura de herencia. */
export interface CategoryHierarchyNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly ownAttributeIds: readonly string[];
}

/**
 * Lista efectiva de una categoría: los heredados primero y los propios después.
 *
 * Es la única regla de herencia del dominio: rechaza un atributo propio que
 * repita uno heredado y conserva el orden de cada lista.
 */
export const mergeAttributeIds = (
  categoryId: string,
  inheritedAttributeIds: readonly string[],
  ownAttributeIds: readonly string[],
): readonly string[] => {
  for (const attributeId of ownAttributeIds) {
    if (inheritedAttributeIds.includes(attributeId)) {
      throw new InvalidCategoryError(
        `la categoría ${categoryId} redeclara el atributo heredado ${attributeId}`,
      );
    }
  }

  return [...inheritedAttributeIds, ...ownAttributeIds];
};

/**
 * Los atributos efectivos de una cadena ordenada de raíz a la categoría actual.
 *
 * No tiene tope de profundidad y usa la misma regla que el constructor: cada
 * nodo suma sus propios después de los que ya hereda, y un duplicado heredado
 * se rechaza nombrando el atributo y la categoría que lo redeclara.
 */
export const resolveEffectiveAttributeIds = (
  chain: readonly CategoryHierarchyNode[],
): readonly string[] => {
  let effective: readonly string[] = [];

  for (const node of chain) {
    effective = mergeAttributeIds(node.id, effective, node.ownAttributeIds);
  }

  return effective;
};
