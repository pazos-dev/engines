import type Category from "../../core/domain/category/category.js";
import {
  CategoryHasChildrenError,
  InvalidCategoryError,
} from "../../core/domain/category/categoryErrors.js";
import {
  mergeAttributeIds,
  resolveEffectiveAttributeIds,
  type CategoryHierarchyNode,
} from "../../core/domain/category/categoryHierarchy.js";
import type { CategoryFilter, CategoryPage } from "../../core/domain/category/categoryQuery.js";
import type CategoryRepository from "../../core/domain/category/categoryRepository.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import { diagnoseRows, type CatalogSession } from "../session.js";
import { foreignKeyViolation, groupRows, PostgresConstraintError } from "../shared/index.js";
import PostgresCategoryQueries from "./queries.js";

/** Un eslabón de la cadena de ancestros, con los atributos que declara. */
type AncestorRow = {
  node_id: string;
  parent_id: string | null;
  own_attribute_ids: readonly string[];
};

/** Un descendiente guardado de la categoría que se escribe: siempre tiene madre. */
type DescendantRow = {
  id: string;
  parent_id: string;
  own_attribute_ids: readonly string[];
};

/** Un nivel del recorrido del subárbol: quién es y qué deja a sus hijas. */
type PendingDescendant = {
  readonly id: string;
  readonly attributeIds: readonly string[];
};

/**
 * La referencia de `categories.parent_id` a la propia tabla.
 *
 * La baja con subcategorías y el alta que deja a una categoría sin su padre son la
 * misma restricción vista desde los dos lados; el nombre la distingue de la de los
 * artículos, que sigue siendo un rechazo técnico del almacén (S10, S13).
 */
const PARENT_CONSTRAINT = "categories_parent_id_fkey";

/** El nombre de la restricción que rechazó la escritura, si el driver lo trae. */
const constraintOf = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const constraint = (error as { constraint?: unknown }).constraint;

  return typeof constraint === "string" ? constraint : undefined;
};

/**
 * Guarda las categorías en PostgreSQL: lo declarado, no lo heredado.
 *
 * Se persisten el nombre, el padre y solo los atributos propios: la lista efectiva
 * la resuelve la lectura con la regla pura de dominio (S2, S7). Las referencias del
 * esquema se hacen valer acá: declarar un atributo no guardado o quitar una
 * categoría con artículos son rechazos técnicos del almacén, que se nombran para que
 * se entiendan sin leer el código de Postgres (S13). Quitar una categoría con hijas,
 * en cambio, es un rechazo del dominio (S10).
 *
 * La validación de la jerarquía y la escritura ocurren en la misma transacción y con
 * un lock de escritura sobre `categories` tomado antes de leer (S5): dos reparentados
 * concurrentes se serializan, así que el segundo ve la cadena que dejó el primero y no
 * puede cerrar un ciclo. El lock es `share row exclusive` y no `exclusive` porque no
 * frena a las lecturas, que siguen corriendo en su foto.
 *
 * Las escrituras piden la transacción de la sesión: adentro de una unidad de trabajo
 * más grande se unen a la de afuera, y sueltas corren en una propia (S1, S2). Las
 * lecturas —la categoría con su lista efectiva, la búsqueda y el subárbol— se delegan
 * a `PostgresCategoryQueries`, que las corre en una sola foto (S14). Cada sentencia
 * nombra el esquema de su dominio, así que ninguna depende del `search_path`.
 */
export default class PostgresCategoryRepository implements CategoryRepository {
  private readonly queries: PostgresCategoryQueries;
  /** El esquema de las categorías, ya validado como identificador. */
  private readonly own: string;
  /** El esquema de los atributos: el guardado comprueba cuál declaró la categoría. */
  private readonly attributes: string;

  constructor(
    private readonly session: CatalogSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.categories);
    this.attributes = assertSchemaName(schemas.attributes);
    this.queries = new PostgresCategoryQueries(session, schemas);
  }

  async findById(id: string): Promise<Category | null> {
    this.session.requireCompany();
    return this.queries.findById(id);
  }

  async findAll(): Promise<readonly Category[]> {
    this.session.requireCompany();
    return this.queries.findAll();
  }

  async findSubtree(categoryId: string): Promise<readonly Category[]> {
    this.session.requireCompany();
    return this.queries.findSubtree(categoryId);
  }

  async save(category: Category): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        await this.lockHierarchy();

        // Todo se valida antes de escribir: un rechazo no deja nada a medias (S5, S6).
        const effective = await this.effectiveOf(category, company);
        await this.ensureDescendantsAccept(category.id, effective, company);

        await this.session.query(
          `insert into ${this.own}.categories (company_id, id, name, name_folded, parent_id)
         values ($1, $2, $3, $4, $5)
         on conflict (company_id, id) do update
           set name = excluded.name,
               name_folded = excluded.name_folded,
               parent_id = excluded.parent_id`,
          [company, category.id, category.name, foldText(category.name), category.parentId],
        );

        // La lista se reemplaza entera con lo que la categoría declara: lo heredado
        // no se guarda, se resuelve al leer (S2). El orden lo declara la categoría.
        await this.session.query(
          `delete from ${this.own}.category_attributes where company_id = $1 and category_id = $2`,
          [company, category.id],
        );
        await this.session.query(
          `insert into ${this.own}.category_attributes (company_id, category_id, position, attribute_id)
         select $1, $2, (position - 1)::int, attribute_id
           from unnest($3::text[]) with ordinality as declared (attribute_id, position)`,
          [company, category.id, category.ownAttributeIds],
        );
      });
    } catch (error) {
      throw await this.translate(error, category, company);
    }
  }

  async remove(id: string): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        await this.lockHierarchy();

        // Con hijas la baja no procede: el árbol quedaría partido (S10).
        const children = await this.session.query(
          `select 1 from ${this.own}.categories
            where company_id = $1 and parent_id = $2 limit 1`,
          [company, id],
        );

        if ((children.rowCount ?? 0) > 0) {
          throw new CategoryHasChildrenError(id);
        }

        await this.session.query(
          `delete from ${this.own}.categories where company_id = $1 and id = $2`,
          [company, id],
        );
      });
    } catch (error) {
      throw this.translateRemoval(error, id);
    }
  }

  async search(filter: CategoryFilter): Promise<CategoryPage> {
    this.session.requireCompany();
    return this.queries.search(filter);
  }

  /**
   * Serializa a los escritores de la jerarquía hasta el fin de la transacción.
   *
   * `share row exclusive` choca con el `row exclusive` implícito de todo insert,
   * update o delete sobre la tabla —y con otro lock igual—, así que dos escritores de
   * categorías no se pisan; las lecturas toman `access share`, que no choca con este
   * lock, y siguen corriendo sin esperar (S5).
   */
  private async lockHierarchy(): Promise<void> {
    await this.session.query(`lock table ${this.own}.categories in share row exclusive mode`);
  }

  /**
   * La lista efectiva que la categoría tiene con el árbol guardado (S7).
   *
   * Es la comprobación completa de una escritura: el padre tiene que existir, la
   * cadena no puede cerrar un ciclo y ningún eslabón puede repetir un atributo que
   * ya hereda.
   */
  private async effectiveOf(category: Category, company: string): Promise<readonly string[]> {
    const chain: readonly CategoryHierarchyNode[] = [
      ...(await this.ancestorsOf(category, company)),
      {
        id: category.id,
        parentId: category.parentId,
        ownAttributeIds: category.ownAttributeIds,
      },
    ];

    return resolveEffectiveAttributeIds(chain);
  }

  /**
   * La cadena guardada de la raíz al padre, en ese orden.
   *
   * Un padre inexistente es una categoría inválida y no una lectura vacía, y una
   * cadena que vuelve a la categoría sería un ciclo: las dos se rechazan acá (S5).
   * Una sola CTE recursiva sube por `parent_id` sin tope de profundidad y trae los
   * atributos propios de cada eslabón.
   */
  private async ancestorsOf(
    category: Category,
    company: string,
  ): Promise<readonly CategoryHierarchyNode[]> {
    if (category.parentId === null) {
      return [];
    }

    const { rows } = await this.session.query<AncestorRow>(
      `with recursive chain as (
         select c.company_id, c.id as node_id, c.parent_id, array[c.id] as path
           from ${this.own}.categories c
          where c.company_id = $2 and c.id = $1
          union all
         select parent.company_id, parent.id, parent.parent_id, chain.path || parent.id
           from chain
           join ${this.own}.categories parent
             on parent.company_id = chain.company_id and parent.id = chain.parent_id
          where not parent.id = any(chain.path)
       )
       select chain.node_id,
              chain.parent_id,
              coalesce(
                (select array_agg(declared.attribute_id order by declared.position)
                   from ${this.own}.category_attributes declared
                  where declared.company_id = chain.company_id
                    and declared.category_id = chain.node_id),
                array[]::text[]
              ) as own_attribute_ids
         from chain
        order by array_length(chain.path, 1) desc`,
      [category.parentId, company],
    );

    if (rows.length === 0) {
      throw new InvalidCategoryError(
        `la categoría ${category.id} cuelga de ${category.parentId}, que no está guardada`,
      );
    }

    if (rows.some((row) => row.node_id === category.id)) {
      throw new InvalidCategoryError(
        `la categoría ${category.id} no puede colgar de ${category.parentId}: sería un ciclo`,
      );
    }

    return rows.map((row) => ({
      id: row.node_id,
      parentId: row.parent_id,
      ownAttributeIds: row.own_attribute_ids,
    }));
  }

  /**
   * Rechaza la escritura si algún descendiente guardado redeclara lo que hereda (S6).
   *
   * El subárbol se lee en una sola CTE recursiva, sin tope de profundidad: cada nivel
   * hereda la lista efectiva que dejó el nivel anterior y la regla pura de dominio
   * juzga el duplicado antes de escribir nada.
   */
  private async ensureDescendantsAccept(
    categoryId: string,
    effective: readonly string[],
    company: string,
  ): Promise<void> {
    const { rows } = await this.session.query<DescendantRow>(
      `with recursive subtree as (
         select c.company_id, c.id, c.parent_id, array[c.id] as path
           from ${this.own}.categories c
          where c.company_id = $1 and c.parent_id = $2
          union all
         select child.company_id, child.id, child.parent_id, subtree.path || child.id
           from subtree
           join ${this.own}.categories child
             on child.company_id = subtree.company_id and child.parent_id = subtree.id
          where not child.id = any(subtree.path)
       )
       select subtree.id,
              subtree.parent_id,
              coalesce(
                (select array_agg(declared.attribute_id order by declared.position)
                   from ${this.own}.category_attributes declared
                  where declared.company_id = subtree.company_id
                    and declared.category_id = subtree.id),
                array[]::text[]
              ) as own_attribute_ids
         from subtree
        order by array_length(subtree.path, 1)`,
      [company, categoryId],
    );

    const ownByCategory = new Map(rows.map((row) => [row.id, row.own_attribute_ids]));
    const childrenByParent = groupRows(
      rows,
      (row) => row.parent_id,
      (row) => row.id,
    );
    const pending: PendingDescendant[] = [{ id: categoryId, attributeIds: effective }];

    for (let index = 0; index < pending.length; index += 1) {
      const parent = pending[index];

      if (parent === undefined) {
        continue;
      }

      for (const childId of childrenByParent.get(parent.id) ?? []) {
        pending.push({
          id: childId,
          attributeIds: mergeAttributeIds(
            childId,
            parent.attributeIds,
            ownByCategory.get(childId) ?? [],
          ),
        });
      }
    }
  }

  /**
   * Nombra el rechazo que dejó una violación de clave foránea al guardar (S13).
   *
   * La referencia al padre se traduce al rechazo de dominio: la categoría no puede
   * colgar de una que ya no está. La otra referencia que la escritura puede romper es
   * la del atributo declarado, así que el que falta es uno de los que la categoría
   * declara: se busca cuál para nombrarlo. El rollback ya dejó la categoría como
   * estaba, así que no queda una fila a medias.
   */
  private async translate(error: unknown, category: Category, company: string): Promise<unknown> {
    if (!foreignKeyViolation(error)) {
      return error;
    }

    if (constraintOf(error) === PARENT_CONSTRAINT) {
      return new InvalidCategoryError(
        `la categoría ${category.id} cuelga de ${category.parentId}, que no está guardada`,
      );
    }

    const rows = await diagnoseRows(() =>
      this.session.query<{ id: string }>(
        `select id from ${this.attributes}.attributes
          where company_id = $1 and id = any($2::text[])`,
        [company, category.ownAttributeIds],
      ),
    );
    const saved = new Set(rows.map((row) => row.id));
    const missing = category.ownAttributeIds.find((attributeId) => !saved.has(attributeId));

    return new PostgresConstraintError(
      `el atributo ${missing ?? category.ownAttributeIds[0] ?? ""} no está guardado: ` +
        `la categoría ${category.id} lo declara`,
      { cause: error },
    );
  }

  /**
   * Nombra el rechazo que dejó una violación de clave foránea al quitar (S13).
   *
   * La referencia a la propia tabla es la categoría que tiene hijas —la jerarquía pudo
   * cambiar después del chequeo— y se traduce al rechazo de dominio (S10). La otra es
   * la del artículo, que lee su categoría: sin ella el artículo guardado no se puede
   * reconstruir, y el mensaje sigue siendo el de siempre.
   */
  private translateRemoval(error: unknown, id: string): unknown {
    if (!foreignKeyViolation(error)) {
      return error;
    }

    if (constraintOf(error) === PARENT_CONSTRAINT) {
      return new CategoryHasChildrenError(id);
    }

    return new PostgresConstraintError(
      `la categoría ${id} todavía tiene artículos: no se puede quitar mientras la usen`,
      { cause: error },
    );
  }
}
