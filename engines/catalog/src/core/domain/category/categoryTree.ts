import type Category from "./category.js";
import { foldText } from "../shared/foldText.js";

/** Nodo de la jerarquía consultable: la categoría y sus hijas anidadas. */
export interface CategoryTreeNode {
  readonly category: Category;
  readonly children: readonly CategoryTreeNode[];
}

/** Categoría con su nombre ya plegado para ordenar una sola vez. */
interface FoldedCategory {
  readonly category: Category;
  readonly key: string;
}

/** Orden por nombre plegado, con desempate final por id: igual que `search`. */
const byFoldedName = (left: FoldedCategory, right: FoldedCategory): number => {
  if (left.key !== right.key) {
    return left.key < right.key ? -1 : 1;
  }

  if (left.category.id === right.category.id) {
    return 0;
  }

  return left.category.id < right.category.id ? -1 : 1;
};

/**
 * Arma el bosque ordenado de categorías: raíces y hermanas anidadas sin tope.
 *
 * Es una regla pura de dominio: no lee ni escribe nada. Una categoría sin padre
 * o cuyo padre no está en el conjunto es raíz, así una lista de subárbol produce
 * su raíz pedida. Las raíces y las hermanas se ordenan por nombre plegado y
 * desempate por id, la misma regla que la búsqueda; las listas y los nodos se
 * devuelven congelados.
 */
export const buildCategoryTree = (categories: readonly Category[]): readonly CategoryTreeNode[] => {
  const ids = new Set(categories.map((category) => category.id));
  const roots: FoldedCategory[] = [];
  const childrenByParent = new Map<string, FoldedCategory[]>();

  for (const category of categories) {
    const entry: FoldedCategory = { category, key: foldText(category.name) };

    if (category.parentId === null || !ids.has(category.parentId)) {
      roots.push(entry);
      continue;
    }

    const siblings = childrenByParent.get(category.parentId) ?? [];

    siblings.push(entry);
    childrenByParent.set(category.parentId, siblings);
  }

  const buildNode = (entry: FoldedCategory): CategoryTreeNode => {
    const children = childrenByParent.get(entry.category.id) ?? [];

    return Object.freeze({
      category: entry.category,
      children: Object.freeze(children.toSorted(byFoldedName).map(buildNode)),
    });
  };

  return Object.freeze(roots.toSorted(byFoldedName).map(buildNode));
};
