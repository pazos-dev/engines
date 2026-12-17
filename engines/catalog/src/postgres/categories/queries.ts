import Category from "../../core/domain/category/category.js";
import {
  resolveEffectiveAttributeIds,
  type CategoryHierarchyNode,
} from "../../core/domain/category/categoryHierarchy.js";
import type { CategoryFilter, CategoryPage } from "../../core/domain/category/categoryQuery.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import { inSnapshot, type CatalogSession } from "../session.js";
import { groupRows } from "../shared/index.js";

/** La fila tal como la devuelve Postgres: una categoría guardada. */
type CategoryRow = {
  id: string;
  name: string;
  parent_id: string | null;
};

/** Un eslabón de la cadena de ancestros de una categoría leída. */
type ChainRow = {
  target_id: string;
  node_id: string;
  parent_id: string | null;
};

/**
 * Lee las categorías guardadas en PostgreSQL, con su lista efectiva de atributos.
 *
 * La búsqueda filtra y ordena por `name_folded`, la columna que escribe el
 * repositorio con `foldText`: la base no pliega, así que la regla es exactamente
 * la misma que la del adaptador en memoria y no depende de `unaccent` ni del
 * diccionario de la instalación (S8). El filtro usa `strpos` y no `like`, porque
 * un nombre con `%` o `_` no tiene por qué ser un comodín.
 *
 * Solo se persisten los atributos propios: la lista efectiva se resuelve al leer
 * la cadena de `parent_id` con una CTE recursiva y la regla pura de dominio (S7).
 * La cadena de ancestros y los atributos propios de toda la ventana se leen en
 * dos consultas, así que ninguna página ni ningún subárbol hace una lectura por
 * categoría ni asume una profundidad fija (S13).
 *
 * La fila de la categoría y su cadena son consultas distintas, así que la lectura
 * corre entera en una sola foto (S14): leerlas sueltas devolvería el nombre viejo
 * con los atributos nuevos, o una categoría ya borrada con su lista.
 *
 * Cada sentencia nombra el esquema de su dominio y filtra por compañía (S6), así que
 * no dependen del `search_path` de la conexión.
 */
export default class PostgresCategoryQueries {
  /** Las columnas de la tabla, en el orden de la fila. */
  private readonly columns = "id, name, parent_id";
  /** El esquema de las categorías, ya validado como identificador. */
  private readonly own: string;

  constructor(
    private readonly session: CatalogSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.categories);
  }

  async findById(id: string): Promise<Category | null> {
    const company = this.session.requireCompany().value;

    return inSnapshot(this.session, async () => {
      const { rows } = await this.session.query<CategoryRow>(
        `select ${this.columns} from ${this.own}.categories
          where company_id = $1 and id = $2`,
        [company, id],
      );
      const row = rows[0];

      if (row === undefined) {
        return null;
      }

      const [resolved] = await this.resolved([row], company);

      return resolved ?? null;
    });
  }

  async findAll(): Promise<readonly Category[]> {
    const company = this.session.requireCompany().value;

    return inSnapshot(this.session, async () => {
      const { rows } = await this.session.query<CategoryRow>(
        `select ${this.columns} from ${this.own}.categories
          where company_id = $1
          order by id collate "C"`,
        [company],
      );

      return this.resolved(rows, company);
    });
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    const company = this.session.requireCompany().value;
    // `null` desactiva el filtro de texto: una sola consulta sirve para los dos casos.
    const folded = filter.text === undefined ? null : foldText(filter.text);
    // Omitido es todas, `null` son las raíces y un id son las hijas directas (S11).
    const rootsOnly = filter.parentId === null;
    const parentId =
      filter.parentId === undefined || filter.parentId === null ? null : filter.parentId;
    const where = `company_id = $1
          and ($2::text is null or strpos(name_folded, $2) > 0)
          and (not $3::boolean or parent_id is null)
          and ($4::text is null or parent_id = $4)`;

    return inSnapshot(this.session, async () => {
      // En serie: la conexión de la foto corre una consulta por vez.
      const page = await this.session.query<CategoryRow>(
        `select ${this.columns} from ${this.own}.categories
          where ${where}
          order by name_folded collate "C", id collate "C"
          limit $5 offset $6`,
        [company, folded, rootsOnly, parentId, filter.limit, filter.offset],
      );
      const count = await this.session.query<{ total: number }>(
        `select count(*)::int as total from ${this.own}.categories where ${where}`,
        [company, folded, rootsOnly, parentId],
      );

      return {
        items: await this.resolved(page.rows, company),
        // Total del filtro completo, no el de la ventana devuelta.
        total: count.rows[0]?.total ?? 0,
      };
    });
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    const company = this.session.requireCompany().value;

    return inSnapshot(this.session, async () => {
      // En ancho y sin tope de profundidad: la categoría pedida primero y después
      // cada nivel, con las hermanas en orden de id (S13).
      const { rows } = await this.session.query<CategoryRow & { depth: number }>(
        `with recursive subtree as (
           select c.company_id, c.id, c.name, c.parent_id, array[c.id] as path
             from ${this.own}.categories c
            where c.company_id = $2 and c.id = $1
            union all
           select child.company_id, child.id, child.name, child.parent_id, subtree.path || child.id
             from subtree
             join ${this.own}.categories child
               on child.company_id = subtree.company_id and child.parent_id = subtree.id
            where not child.id = any(subtree.path)
         )
         select id, name, parent_id, array_length(subtree.path, 1) as depth
           from subtree
          order by depth, subtree.id collate "C"`,
        [categoryId, company],
      );

      return this.resolved(rows, company);
    });
  }

  /**
   * Reconstruye las filas con su lista efectiva de atributos.
   *
   * La cadena de ancestros de toda la página y los atributos propios de todos los
   * eslabones se leen en bloque: la lista efectiva la resuelve la regla pura de
   * dominio, no una copia de la regla en el adaptador (S7, S13).
   */
  private async resolved(
    rows: readonly CategoryRow[],
    company: string,
  ): Promise<readonly Category[]> {
    if (rows.length === 0) {
      return [];
    }

    const chains = await this.chainsOf(
      rows.map((row) => row.id),
      company,
    );
    const nodeIds = new Set<string>();

    for (const chain of chains.values()) {
      for (const link of chain) {
        nodeIds.add(link.node_id);
      }
    }

    const ownByCategory = await this.ownAttributeIdsOf([...nodeIds], company);

    return rows.map((row) => {
      const chain = chains.get(row.id) ?? [];
      const nodes: CategoryHierarchyNode[] = chain.map((link) => ({
        id: link.node_id,
        parentId: link.parent_id,
        ownAttributeIds: ownByCategory.get(link.node_id) ?? [],
      }));
      // La cadena viene de la raíz a la categoría; los ancestros son todo menos ella.
      const ancestors = nodes.filter((node) => node.id !== row.id);

      return new Category(row.id, row.name, ownByCategory.get(row.id) ?? [], {
        parentId: row.parent_id,
        inheritedAttributeIds: resolveEffectiveAttributeIds(ancestors),
      });
    });
  }

  /**
   * Las cadenas de ancestros de las categorías pedidas, de la raíz a cada una.
   *
   * Una CTE recursiva sube por `parent_id` desde cada id y devuelve todos los
   * eslabones en una sola consulta; la profundidad ordena de la raíz hacia abajo.
   * El camino corta si la cadena se cerrara, así la lectura tampoco se cuelga con
   * un árbol inconsistente (S13).
   */
  private async chainsOf(
    ids: readonly string[],
    company: string,
  ): Promise<Map<string, readonly ChainRow[]>> {
    const { rows } = await this.session.query<ChainRow & { depth: number }>(
      `with recursive chain as (
         select c.company_id, c.id as target_id, c.id as node_id, c.parent_id, array[c.id] as path
           from ${this.own}.categories c
          where c.company_id = $1 and c.id = any($2::text[])
          union all
         select chain.company_id, chain.target_id, parent.id, parent.parent_id, chain.path || parent.id
           from chain
           join ${this.own}.categories parent
             on parent.company_id = chain.company_id and parent.id = chain.parent_id
          where not parent.id = any(chain.path)
       )
       select target_id, node_id, parent_id
         from chain
        order by chain.target_id collate "C", array_length(chain.path, 1) desc`,
      [company, ids],
    );

    return groupRows(
      rows,
      (row) => row.target_id,
      (row) => row,
    );
  }

  /** Los atributos propios de todas las categorías pedidas, en el orden declarado. */
  private async ownAttributeIdsOf(
    categoryIds: readonly string[],
    company: string,
  ): Promise<Map<string, readonly string[]>> {
    const { rows } = await this.session.query<{ category_id: string; attribute_id: string }>(
      `select category_id, attribute_id from ${this.own}.category_attributes
        where company_id = $1 and category_id = any($2::text[])
        order by category_id, position`,
      [company, categoryIds],
    );

    return groupRows(
      rows,
      (row) => row.category_id,
      (row) => row.attribute_id,
    );
  }
}
