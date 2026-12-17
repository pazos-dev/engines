import { describe, expect, it } from "vitest";

import Category from "../../../../src/core/domain/category/category.js";
import {
  buildCategoryTree,
  type CategoryTreeNode,
} from "../../../../src/core/domain/category/categoryTree.js";

/** Una categoría mínima: para el árbol solo importan nombre, id y padre. */
const category = (id: string, name: string, parentId: string | null = null): Category =>
  new Category(id, name, [], { parentId });

/** Los ids de la lista de nodos, en el orden en que salieron. */
const idsOf = (nodes: readonly CategoryTreeNode[]): readonly string[] =>
  nodes.map((node) => node.category.id);

describe("buildCategoryTree", () => {
  it("un conjunto vacío devuelve un bosque vacío congelado", () => {
    const tree = buildCategoryTree([]);

    expect(tree).toEqual([]);
    expect(Object.isFrozen(tree)).toBe(true);
  });

  it("una sola categoría sin padre es una raíz sin hijas", () => {
    const root = category("cat-1", "Carnes");

    const tree = buildCategoryTree([root]);

    expect(tree).toHaveLength(1);
    expect(tree[0]?.category).toBe(root);
    expect(tree[0]?.children).toEqual([]);
    expect(Object.isFrozen(tree[0])).toBe(true);
    expect(Object.isFrozen(tree[0]?.children)).toBe(true);
  });

  it("anida los descendientes a cualquier profundidad", () => {
    // Ocho niveles y en orden inverso: el armado no depende del orden recibido.
    const categories = Array.from({ length: 8 }, (_, level) =>
      category(`cat-${level}`, `Nivel ${level}`, level === 0 ? null : `cat-${level - 1}`),
    ).toReversed();

    const tree = buildCategoryTree(categories);
    const ids: string[] = [];
    let node: CategoryTreeNode | undefined = tree[0];

    while (node !== undefined) {
      ids.push(node.category.id);
      node = node.children[0];
    }

    expect(tree).toHaveLength(1);
    expect(ids).toEqual(Array.from({ length: 8 }, (_, level) => `cat-${level}`));
  });

  it("ordena las raíces por nombre plegado y desempata por id", () => {
    const tree = buildCategoryTree([
      category("cat-d", "Zeta"),
      category("cat-b", "ÁRBOL"),
      category("cat-c", "Banana"),
      category("cat-a", "arbol"),
    ]);

    expect(idsOf(tree)).toEqual(["cat-a", "cat-b", "cat-c", "cat-d"]);
  });

  it("ordena las hermanas con la misma regla que las raíces", () => {
    const tree = buildCategoryTree([
      category("cat-raiz", "Dispositivos"),
      category("cat-b", "ÁRBOL", "cat-raiz"),
      category("cat-a", "arbol", "cat-raiz"),
      category("cat-c", "Banana", "cat-raiz"),
    ]);

    expect(idsOf(tree[0]?.children ?? [])).toEqual(["cat-a", "cat-b", "cat-c"]);
  });

  it("una categoría con el padre fuera del conjunto es raíz del bosque", () => {
    const tree = buildCategoryTree([
      category("cat-raiz", "Dispositivos"),
      category("cat-hija", "Pantallas", "cat-externo"),
      category("cat-nieta", "Táctiles", "cat-hija"),
    ]);

    expect(idsOf(tree)).toEqual(["cat-raiz", "cat-hija"]);
    expect(idsOf(tree[1]?.children ?? [])).toEqual(["cat-nieta"]);
  });

  it("la lista de un subárbol produce su raíz aunque su padre exista fuera", () => {
    const subtree = [category("cat-hija", "Pantallas", "cat-raiz")];
    const tree = buildCategoryTree([...subtree, category("cat-nieta", "Táctiles", "cat-hija")]);

    expect(idsOf(tree)).toEqual(["cat-hija"]);
    expect(idsOf(tree[0]?.children ?? [])).toEqual(["cat-nieta"]);
  });
});
