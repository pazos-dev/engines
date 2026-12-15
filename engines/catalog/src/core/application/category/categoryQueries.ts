import type Category from "../../domain/category/category.js";
import type CategoryRepository from "../../domain/category/categoryRepository.js";
import { buildCategoryTree } from "../../domain/category/categoryTree.js";
import type { CategoryTreeNode } from "../../domain/category/categoryTree.js";
import { resolvePage } from "../shared/searchPage.js";

export type { CategoryTreeNode };

/** Pedido de jerarquía: sin `rootId` es todo el bosque; con id, ese subárbol. */
export interface CategoryTreeInput {
  readonly rootId?: string;
}

/** Página pedida por el llamador: las dos partes son opcionales. */
export interface CategorySearchPage {
  readonly offset?: number;
  readonly limit?: number;
}

/** Pedido de lectura: qué buscar y qué ventana traer. */
export interface CategorySearchInput {
  readonly text?: string;
  /**
   * Filtro por jerarquía: omitido es todas, `null` son las raíces y un id son
   * las hijas directas de esa categoría (S11).
   */
  readonly parentId?: string | null;
  readonly page?: CategorySearchPage;
}

/** Lectura resuelta: la ventana devuelta y el total del mismo filtro. */
export interface CategorySearchResult {
  readonly items: readonly Category[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
}

/**
 * Consultas de categoría: solo lectura, sin mutar nada.
 *
 * `search` normaliza la página, llama una sola vez al puerto y devuelve la
 * ventana con el total del mismo filtro. `hierarchy` lee el conjunto completo o
 * el subárbol pedido una sola vez y lo arma con la regla pura del dominio. No
 * resuelve ni crea atributos: la lectura no toca el puerto de atributos.
 * Devuelve entidades `Category`, sin DTO ni mapper.
 */
export default class CategoryQueries {
  private readonly _categoryRepository: CategoryRepository;

  constructor(categoryRepository: CategoryRepository) {
    this._categoryRepository = categoryRepository;
  }

  async search(input: CategorySearchInput): Promise<CategorySearchResult> {
    // Se valida la página antes de leer: una página inválida no llega al puerto.
    const page = resolvePage(input.page);

    const found = await this._categoryRepository.search({
      // `text` se omite cuando no vino: ausente es "todas", no vacío.
      ...(input.text === undefined ? {} : { text: input.text }),
      // Igual con el padre: omitido no filtra, `null` pide solo las raíces.
      ...(input.parentId === undefined ? {} : { parentId: input.parentId }),
      offset: page.offset,
      limit: page.limit,
    });

    return {
      items: found.items,
      total: found.total,
      offset: page.offset,
      limit: page.limit,
    };
  }

  /**
   * Devuelve la jerarquía anidada: el bosque de raíces con sus descendientes.
   *
   * Sin `rootId` lee todas las categorías una vez; con `rootId` reusa el
   * subárbol, que queda en un único nodo raíz (lista vacía si no existe).
   */
  async hierarchy(input: CategoryTreeInput = {}): Promise<readonly CategoryTreeNode[]> {
    if (input.rootId === undefined) {
      return buildCategoryTree(await this._categoryRepository.findAll());
    }

    return buildCategoryTree(await this._categoryRepository.findSubtree(input.rootId));
  }
}
