import DomainError from "../shared/domainError.js";

/** Categoría cuyos datos violan un invariante del dominio. */
export class InvalidCategoryError extends DomainError {
  readonly code = "CATEGORY_INVALID";

  constructor(readonly reason: string) {
    super(`Categoría inválida: ${reason}`);
  }
}

/**
 * Categoría que no se puede dar de baja porque todavía tiene subcategorías.
 *
 * Es una regla del dominio y no del almacén: el árbol quedaría partido si se
 * quitara un nodo que otros cuelgan, y ningún adaptador puede decidir otra cosa.
 */
export class CategoryHasChildrenError extends DomainError {
  readonly code = "CATEGORY_HAS_CHILDREN";

  constructor(readonly categoryId: string) {
    super(`No se puede quitar la categoría ${categoryId}: todavía tiene subcategorías`);
  }
}
