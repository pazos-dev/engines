import Category from "../core/domain/category/category.js";
import {
  CategoryHasChildrenError,
  InvalidCategoryError,
} from "../core/domain/category/categoryErrors.js";
import {
  mergeAttributeIds,
  resolveEffectiveAttributeIds,
} from "../core/domain/category/categoryHierarchy.js";
import type { CategoryFilter, CategoryPage } from "../core/domain/category/categoryQuery.js";
import type CategoryRepository from "../core/domain/category/categoryRepository.js";
import CompanyId from "../core/domain/shared/companyId.js";
import { foldText } from "../core/domain/shared/foldText.js";

/** Categoría con su nombre ya plegado: se pliega una vez y se reusa. */
interface FoldedCategory {
  readonly category: Category;
  readonly key: string;
}

/** Un nivel del recorrido en ancho: quién es y qué deja a sus hijas. */
interface PendingNode {
  readonly id: string;
  readonly attributeIds: readonly string[];
}

/** Orden por nombre plegado, con desempate final por id: páginas estables. */
const byFoldedName = (left: FoldedCategory, right: FoldedCategory): number => {
  if (left.key !== right.key) {
    return left.key < right.key ? -1 : 1;
  }

  if (left.category.id === right.category.id) {
    return 0;
  }

  return left.category.id < right.category.id ? -1 : 1;
};

/** Orden por id: los recorridos del árbol son iguales entre dos lecturas. */
const byId = (left: Category, right: Category): number => {
  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? -1 : 1;
};

/** Compara dos listas de ids en orden: la lista efectiva es sensible al orden. */
const sameIds = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index]);

/**
 * Guarda las categorías en memoria: sirve para probar el motor sin base de datos.
 *
 * Se persiste lo que declara cada categoría —nombre, padre y atributos propios—
 * y la lista efectiva se recalcula al leer con la regla pura del dominio: un
 * cambio en un ancestro se ve en el acto y lo heredado nunca se guarda dos veces
 * (S2, S7).
 *
 * La comprobación y la escritura ocurren en el mismo tick (S5): `save` valida
 * entero —padre existente, sin ciclos y con los descendientes de acuerdo— antes
 * de tocar el mapa, así que un rechazo no deja nada escrito a medias.
 */
export default class InMemoryCategoryRepository implements CategoryRepository {
  private readonly _company: CompanyId;
  /** Lo persistido: cada categoría con su padre y sus atributos propios. */
  private readonly stored = new Map<string, Category>();

  constructor(companyId: string) {
    this._company = new CompanyId(companyId);
  }

  /** La compañía de esta instancia: el aislamiento en memoria es por repositorio. */
  get company(): CompanyId {
    return this._company;
  }

  async findById(id: string): Promise<Category | null> {
    const category = this.stored.get(id);

    return category === undefined ? null : this.resolved(category);
  }

  async findAll(): Promise<readonly Category[]> {
    return [...this.stored.values()].toSorted(byId).map((category) => this.resolved(category));
  }

  async save(category: Category): Promise<void> {
    // Todo se valida antes de escribir y sin esperar en el medio: nada de lo
    // que se comprueba acá puede cambiar entre la comprobación y la escritura.
    const effective = this.effectiveOf(category);
    this.ensureDescendantsAccept(category.id, effective);

    this.stored.set(category.id, category);
  }

  async remove(id: string): Promise<void> {
    // Con hijas la baja no procede: el árbol quedaría partido (S10).
    if (this.childrenOf(id).length > 0) {
      throw new CategoryHasChildrenError(id);
    }

    this.stored.delete(id);
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    const folded = filter.text === undefined ? null : foldText(filter.text);

    // Un solo plegado por categoría: el filtro y el orden reusan la misma clave.
    const entries: FoldedCategory[] = [...this.stored.values()].map((category) => ({
      category,
      key: foldText(category.name),
    }));

    // Copia ordenada: el orden guardado no cambia por consultar.
    const matches = entries
      .filter((entry) => folded === null || entry.key.includes(folded))
      // Omitido es todas: `null` pide las raíces y un id las hijas directas.
      .filter(
        (entry) => filter.parentId === undefined || entry.category.parentId === filter.parentId,
      )
      .toSorted(byFoldedName);

    return {
      items: matches
        .slice(filter.offset, filter.offset + filter.limit)
        .map((entry) => this.resolved(entry.category)),
      // Total del filtro completo, no el de la ventana devuelta.
      total: matches.length,
    };
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    const root = this.stored.get(categoryId);

    if (root === undefined) {
      return [];
    }

    // En ancho y sin tope de profundidad: la categoría pedida primero y después
    // cada nivel, con las hermanas en orden de id (S13).
    const subtree: Category[] = [];
    const pending: Category[] = [root];

    for (let index = 0; index < pending.length; index += 1) {
      const node = pending[index];

      if (node === undefined) {
        continue;
      }

      subtree.push(this.resolved(node));
      pending.push(...this.childrenOf(node.id));
    }

    return subtree;
  }

  /**
   * Devuelve la categoría tal como se lee: con su lista efectiva resuelta.
   *
   * Lo guardado es lo declarado, así que la lista efectiva se recalcula
   * recorriendo los ancestros guardados. La instancia guardada se reusa cuando
   * ya tiene exactamente esa lista: es inmutable y está al día, y devolverla
   * mantiene la identidad que espera quien acaba de guardarla.
   */
  private resolved(category: Category): Category {
    const inherited = this.inheritedOf(category.id, category.parentId);
    const effective = mergeAttributeIds(category.id, inherited, category.ownAttributeIds);

    if (sameIds(category.attributeIds, effective)) {
      return category;
    }

    return new Category(category.id, category.name, category.ownAttributeIds, {
      parentId: category.parentId,
      inheritedAttributeIds: inherited,
    });
  }

  /**
   * Lista efectiva que la categoría tendría con el árbol guardado.
   *
   * Es la comprobación completa de una escritura: el padre tiene que existir, la
   * cadena no puede cerrar un ciclo y ningún ancestro puede repetir un atributo
   * que ya se hereda.
   */
  private effectiveOf(category: Category): readonly string[] {
    return resolveEffectiveAttributeIds([
      ...this.ancestorsOf(category.id, category.parentId),
      category,
    ]);
  }

  /**
   * La cadena guardada de la raíz al padre, en ese orden.
   *
   * Un padre inexistente es una categoría inválida y no una lectura vacía, y un
   * ciclo guardado no se puede resolver: las dos cosas se rechazan acá.
   */
  private ancestorsOf(categoryId: string, parentId: string | null): readonly Category[] {
    const chain: Category[] = [];
    const seen = new Set<string>();
    let currentId = parentId;

    while (currentId !== null) {
      if (currentId === categoryId || seen.has(currentId)) {
        throw new InvalidCategoryError(
          `la categoría ${categoryId} no puede colgar de ${currentId}: sería un ciclo`,
        );
      }

      seen.add(currentId);
      const ancestor = this.stored.get(currentId);

      if (ancestor === undefined) {
        throw new InvalidCategoryError(
          `la categoría ${categoryId} cuelga de ${currentId}, que no está guardada`,
        );
      }

      chain.push(ancestor);
      currentId = ancestor.parentId;
    }

    return chain.toReversed();
  }

  /** Los atributos efectivos que la categoría hereda de sus ancestros guardados. */
  private inheritedOf(categoryId: string, parentId: string | null): readonly string[] {
    return resolveEffectiveAttributeIds(this.ancestorsOf(categoryId, parentId));
  }

  /**
   * Rechaza la escritura si algún descendiente guardado redeclara lo que hereda.
   *
   * Recorre en ancho desde la categoría que se guarda: cada nivel hereda la
   * lista efectiva que dejó el nivel anterior, así el cambio llega hasta la
   * última hoja (S6).
   */
  private ensureDescendantsAccept(categoryId: string, effective: readonly string[]): void {
    const pending: PendingNode[] = [{ id: categoryId, attributeIds: effective }];

    for (let index = 0; index < pending.length; index += 1) {
      const parent = pending[index];

      if (parent === undefined) {
        continue;
      }

      for (const child of this.childrenOf(parent.id)) {
        pending.push({
          id: child.id,
          attributeIds: mergeAttributeIds(child.id, parent.attributeIds, child.ownAttributeIds),
        });
      }
    }
  }

  /** Las hijas guardadas de una categoría, en orden de id: recorridos estables. */
  private childrenOf(categoryId: string): readonly Category[] {
    return [...this.stored.values()]
      .filter((category) => category.parentId === categoryId)
      .toSorted(byId);
  }
}
