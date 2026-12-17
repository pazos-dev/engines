// Decisión del dueño (B, S22): el adaptador importa los tres errores de id de la
// capa de aplicación para poder lanzarlos. Es la misma dependencia aceptada en
// `inMemoryArticleRepository.ts`: mover las clases rompería la jerarquía pública.
import {
  ArticleAlreadyExistsError,
  ArticleNotFoundError,
  ArticleStaleError,
} from "../../core/application/article/articleErrors.js";
import type Article from "../../core/domain/article/article.js";
import type { ArticleAttributeValue } from "../../core/domain/article/article.js";
import { SkuAlreadyExistsError } from "../../core/domain/article/articleErrors.js";
import type { ArticleFilter, ArticlePage } from "../../core/domain/article/articleQuery.js";
import type ArticleRepository from "../../core/domain/article/articleRepository.js";
import type { ArticleState } from "../../core/domain/article/articleRepository.js";
import type { ArticleVariantData } from "../../core/domain/article/articleVariant.js";
import { foldText } from "../../core/domain/shared/foldText.js";
import { assertSchemaName } from "../createSchema.js";
import type { CatalogSchemas } from "../schemas/index.js";
import { diagnoseRows, type CatalogSession } from "../session.js";
import { foreignKeyViolation, PostgresConstraintError, uniqueViolation } from "../shared/index.js";
import PostgresArticleQueries from "./queries.js";

/** La primera revisión de un artículo: la del alta (S6). */
const FIRST_REVISION = 1;

/**
 * Guarda los artículos en PostgreSQL: escritura, búsqueda y compare-and-swap.
 *
 * La revisión es una columna y el chequeo no se hace leyendo y después
 * escribiendo: es un `update ... where company_id = $1 and id = $2 and revision = $3`,
 * una sola sentencia. Eso es lo que hace que dos escritores no se pisen (S6);
 * separarlo en dos pasos rompería la garantía aunque los tests en memoria siguieran
 * verdes.
 *
 * Todo lo que escribe corre en la transacción de la sesión: si el sku falla después
 * del compare-and-swap, el `rollback` revierte también la revisión (S10), y adentro
 * de una unidad de trabajo más grande la escritura se une a la de afuera en vez de
 * abrir otra (S1, S2).
 *
 * La reconstrucción del agregado vive en `PostgresArticleQueries`, que es la única
 * forma de armarlo: las lecturas se le delegan, para que no haya dos recorridos que
 * puedan discrepar (S17).
 *
 * Cada sentencia nombra el esquema de los artículos y filtra por compañía (S6), así
 * que ninguna depende del `search_path` de la conexión.
 */
export default class PostgresArticleRepository implements ArticleRepository {
  private readonly queries: PostgresArticleQueries;
  /**
   * Las filas de los valores fijos: una por posición del arreglo informado, no del
   * atributo (S7), para que el alta y el update compartan una sola forma.
   */
  private readonly articleValueRows = `select $1, $2, (position - 1)::int, attribute_id, value
         from unnest($3::text[], $4::text[]) with ordinality
           as declared (attribute_id, value, position)`;
  /** Las filas de las variantes, en el orden del arreglo informado. */
  private readonly variantRows = `select $1, $2, (position - 1)::int, id, name, sku
         from unnest($3::text[], $4::text[], $5::text[]) with ordinality
           as declared (id, name, sku, position)`;
  /** Las filas de los valores de cada variante: la posición es la de su variante. */
  private readonly variantValueRows = `select $1, variant_id, slot, attribute_id, value
         from unnest($2::text[], $3::int[], $4::text[], $5::text[])
           as declared (variant_id, slot, attribute_id, value)`;
  /** El esquema de los artículos, ya validado como identificador. */
  private readonly own: string;

  constructor(
    private readonly session: CatalogSession,
    schemas: CatalogSchemas,
  ) {
    this.own = assertSchemaName(schemas.articles);
    this.queries = new PostgresArticleQueries(session, schemas);
  }

  async findById(id: string): Promise<Article | null> {
    this.session.requireCompany();
    return this.queries.findById(id);
  }

  async findByIds(ids: readonly string[]): Promise<readonly Article[]> {
    this.session.requireCompany();
    return this.queries.findByIds(ids);
  }

  async stateOf(id: string): Promise<ArticleState | null> {
    this.session.requireCompany();
    return this.queries.stateOf(id);
  }

  async findByVariantSku(sku: string): Promise<Article | null> {
    this.session.requireCompany();
    return this.queries.findByVariantSku(sku);
  }

  async insert(article: Article): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        const taken = await this.session.query(
          `select 1 from ${this.own}.articles where company_id = $1 and id = $2`,
          [company, article.id],
        );

        if ((taken.rowCount ?? 0) > 0) {
          throw new ArticleAlreadyExistsError(article.id);
        }

        await this.ensureSkusAreFree(article, [], company);

        await this.session.query(
          `insert into ${this.own}.articles
             (company_id, id, name, name_folded, category_id, revision)
         values ($1, $2, $3, $4, $5, $6)`,
          [
            company,
            article.id,
            article.name,
            foldText(article.name),
            article.categoryId,
            FIRST_REVISION,
          ],
        );

        await this.writeValues(company, article.id, article.attributes);
        await this.writeVariants(company, article.id, article.variants);
      });
    } catch (error) {
      throw await this.translate(error, article, company);
    }
  }

  async update(article: Article, expectedRevision: number): Promise<void> {
    const company = this.session.requireCompany().value;

    try {
      await this.session.transaction(async () => {
        // El compare-and-swap: si la revisión cambió desde la lectura, no toca nada.
        const written = await this.session.query(
          `update ${this.own}.articles
            set name = $4,
                name_folded = $5,
                category_id = $6,
                revision = revision + 1
          where company_id = $1 and id = $2 and revision = $3`,
          [
            company,
            article.id,
            expectedRevision,
            article.name,
            foldText(article.name),
            article.categoryId,
          ],
        );

        if ((written.rowCount ?? 0) === 0) {
          throw await this.rejectionOf(article.id, expectedRevision, company);
        }

        // El sku se juzga después de la revisión y sin contar los del propio
        // artículo, que se están reemplazando (S6). Si falla, revierte la revisión.
        await this.ensureSkusAreFree(
          article,
          await this.variantIdsOf(article.id, company),
          company,
        );

        // Las listas se escriben por delta: la fila que no cambió no se toca (S19).
        await this.syncValues(company, article.id, article.attributes);
        await this.syncVariants(company, article.id, article.variants);
      });
    } catch (error) {
      throw await this.translate(error, article, company);
    }
  }

  async remove(id: string): Promise<void> {
    const company = this.session.requireCompany().value;

    await this.session.transaction(async () => {
      await this.session.query(
        `delete from ${this.own}.articles where company_id = $1 and id = $2`,
        [company, id],
      );
    });
  }

  async search(filter: ArticleFilter): Promise<ArticlePage> {
    this.session.requireCompany();
    return this.queries.search(filter);
  }

  /**
   * Distingue los dos rechazos del compare-and-swap (S6).
   *
   * Sin artículo no hay revisión que juzgar; con artículo, la revisión guardada no
   * es la esperada y algo cambió desde la lectura.
   */
  private async rejectionOf(id: string, expectedRevision: number, company: string): Promise<Error> {
    const { rows } = await this.session.query<{ revision: number }>(
      `select revision from ${this.own}.articles
        where company_id = $1 and id = $2`,
      [company, id],
    );

    if (rows[0] === undefined) {
      return new ArticleNotFoundError(id);
    }

    return new ArticleStaleError(id, expectedRevision);
  }

  /** Los ids de las variantes que el artículo tiene guardadas ahora mismo. */
  private async variantIdsOf(articleId: string, company: string): Promise<readonly string[]> {
    const { rows } = await this.session.query<{ id: string }>(
      `select id from ${this.own}.article_variants
        where company_id = $1 and article_id = $2`,
      [company, articleId],
    );

    return rows.map((row) => row.id);
  }

  /**
   * El sku es único dentro de la compañía: el de otro artículo es un rechazo (S9).
   *
   * Se comprueba antes de escribir para respetar el orden de los rechazos; la
   * restricción única sigue estando detrás por si dos escritores empatan.
   */
  private async ensureSkusAreFree(
    article: Article,
    ownVariantIds: readonly string[],
    company: string,
  ): Promise<void> {
    const skus = article.variants.map((variant) => variant.sku);
    const rows = await diagnoseRows(() =>
      this.session.query<{ sku: string }>(
        `select sku from ${this.own}.article_variants
          where company_id = $1
            and sku = any($2::text[])
            and not (id = any($3::text[]))`,
        [company, skus, ownVariantIds],
      ),
    );
    const taken = rows[0];

    if (taken !== undefined) {
      throw new SkuAlreadyExistsError(taken.sku);
    }
  }

  /** Guarda los valores fijos del artículo, en su orden. */
  private async writeValues(
    company: string,
    articleId: string,
    values: readonly ArticleAttributeValue[],
  ): Promise<void> {
    if (values.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.article_values
         (company_id, article_id, position, attribute_id, value)
       ${this.articleValueRows}`,
      [
        company,
        articleId,
        values.map((value) => value.attributeId),
        values.map((value) => value.value),
      ],
    );
  }

  /**
   * Guarda las variantes con sus valores, en su orden.
   *
   * Los valores de todas las variantes van en una sola sentencia: la posición es
   * la de cada variante, no la de la lista completa.
   */
  private async writeVariants(
    company: string,
    articleId: string,
    variants: readonly ArticleVariantData[],
  ): Promise<void> {
    if (variants.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.article_variants
         (company_id, article_id, position, id, name, sku)
       ${this.variantRows}`,
      [
        company,
        articleId,
        variants.map((variant) => variant.id),
        variants.map((variant) => variant.name),
        variants.map((variant) => variant.sku),
      ],
    );

    await this.session.query(
      `insert into ${this.own}.article_variant_values
         (company_id, variant_id, position, attribute_id, value)
       ${this.variantValueRows}`,
      [
        company,
        variants.flatMap((variant) => variant.attributes.map(() => variant.id)),
        variants.flatMap((variant) => variant.attributes.map((_, slot) => slot)),
        variants.flatMap((variant) => variant.attributes.map((value) => value.attributeId)),
        variants.flatMap((variant) => variant.attributes.map((value) => value.value)),
      ],
    );
  }

  /**
   * Deja los valores fijos iguales a la lista informada, escribiendo sólo lo que
   * cambió (S19).
   *
   * La clave es la posición, así que el `on conflict` actualiza la fila que ya
   * ocupa ese lugar y el `where` evita reescribirla cuando el valor es el mismo:
   * eso es lo que no deja tuplas muertas por cambiar un nombre. Con la lista nueva
   * vacía no hay nada que insertar y el barrido, que arranca en 0, se lleva todo.
   */
  private async syncValues(
    company: string,
    articleId: string,
    values: readonly ArticleAttributeValue[],
  ): Promise<void> {
    if (values.length > 0) {
      await this.session.query(
        `insert into ${this.own}.article_values
           (company_id, article_id, position, attribute_id, value)
         ${this.articleValueRows}
         on conflict (company_id, article_id, position) do update
            set attribute_id = excluded.attribute_id,
                value = excluded.value
          where (${this.own}.article_values.attribute_id, ${this.own}.article_values.value)
                is distinct from (excluded.attribute_id, excluded.value)`,
        [
          company,
          articleId,
          values.map((value) => value.attributeId),
          values.map((value) => value.value),
        ],
      );
    }

    await this.session.query(
      `delete from ${this.own}.article_values
        where company_id = $1 and article_id = $2 and position >= $3`,
      [company, articleId, values.length],
    );
  }

  /**
   * Deja las variantes iguales a la lista informada, escribiendo sólo lo que
   * cambió (S19).
   *
   * Primero salen las que ya no están **y las que cambian de lugar**: el único
   * `(company_id, article_id, position)` no admite el intercambio transitorio de dos
   * filas, así que la que se mueve se vuelve a escribir en vez de desfasar posiciones.
   * El resto se actualiza en su lugar y, si nada cambió, el `where` no la toca. La
   * baja en cascada se lleva los valores de las variantes que salen, y por eso los
   * valores se escriben después de las variantes.
   */
  private async syncVariants(
    company: string,
    articleId: string,
    variants: readonly ArticleVariantData[],
  ): Promise<void> {
    await this.session.query(
      `delete from ${this.own}.article_variants v
        where v.company_id = $1
          and v.article_id = $2
          and not exists (
            select 1 from unnest($3::text[], $4::int[]) as kept (id, position)
             where kept.id = v.id and kept.position = v.position
          )`,
      [
        company,
        articleId,
        variants.map((variant) => variant.id),
        variants.map((_, position) => position),
      ],
    );

    if (variants.length === 0) {
      return;
    }

    await this.session.query(
      `insert into ${this.own}.article_variants
         (company_id, article_id, position, id, name, sku)
       ${this.variantRows}
       on conflict (company_id, id) do update
          set article_id = excluded.article_id,
              position = excluded.position,
              name = excluded.name,
              sku = excluded.sku
        where (${this.own}.article_variants.article_id, ${this.own}.article_variants.position,
               ${this.own}.article_variants.name, ${this.own}.article_variants.sku)
              is distinct from (excluded.article_id, excluded.position,
                                excluded.name, excluded.sku)`,
      [
        company,
        articleId,
        variants.map((variant) => variant.id),
        variants.map((variant) => variant.name),
        variants.map((variant) => variant.sku),
      ],
    );

    await this.syncVariantValues(company, variants);
  }

  /**
   * Deja los valores de cada variante iguales a los informados (S19).
   *
   * La clave es `(company_id, variant_id, position)`, así que un valor que sigue en su
   * lugar no se reescribe. El barrido es por variante y arranca en la cantidad nueva:
   * la variante que quedó con menos valores pierde los de más adelante, y la que
   * quedó sin valores los pierde todos.
   */
  private async syncVariantValues(
    company: string,
    variants: readonly ArticleVariantData[],
  ): Promise<void> {
    if (variants.some((variant) => variant.attributes.length > 0)) {
      await this.session.query(
        `insert into ${this.own}.article_variant_values
           (company_id, variant_id, position, attribute_id, value)
         ${this.variantValueRows}
         on conflict (company_id, variant_id, position) do update
            set attribute_id = excluded.attribute_id,
                value = excluded.value
          where (${this.own}.article_variant_values.attribute_id,
                 ${this.own}.article_variant_values.value)
                is distinct from (excluded.attribute_id, excluded.value)`,
        [
          company,
          variants.flatMap((variant) => variant.attributes.map(() => variant.id)),
          variants.flatMap((variant) => variant.attributes.map((_, slot) => slot)),
          variants.flatMap((variant) => variant.attributes.map((value) => value.attributeId)),
          variants.flatMap((variant) => variant.attributes.map((value) => value.value)),
        ],
      );
    }

    await this.session.query(
      `delete from ${this.own}.article_variant_values vv
         using unnest($2::text[], $3::int[]) as kept (variant_id, kept_values)
        where vv.company_id = $1
          and vv.variant_id = kept.variant_id
          and vv.position >= kept.kept_values`,
      [
        company,
        variants.map((variant) => variant.id),
        variants.map((variant) => variant.attributes.length),
      ],
    );
  }

  /**
   * Nombra el rechazo que dejó una violación de restricción.
   *
   * Es la carrera que ganó después del chequeo: la restricción rechazó, así que no
   * quedó nada escrito y sólo falta decir cuál de los rechazos del puerto es. Un id
   * de variante repetido no es un rechazo del catálogo, es una falla del almacén
   * (S9), así que sale como error de infraestructura. La categoría sí es una
   * referencia del esquema: si no está guardada, el alta (o la actualización) no
   * puede quedar hecha y el rechazo nombra cuál falta (S13).
   *
   * Corre después del cierre de la transacción y consulta la sesión, que abre su
   * propia transacción corta: lee lo mismo que leería la conexión que falló, ya con
   * el `rollback` hecho.
   *
   * Toda rama cierra en un error con clase y `code` —del puerto o de
   * infraestructura— y con el error del driver como causa (S18).
   */
  private async translate(error: unknown, article: Article, company: string): Promise<unknown> {
    if (foreignKeyViolation(error)) {
      return new PostgresConstraintError(
        `la categoría ${article.categoryId} no está guardada: el artículo ${article.id} no se puede guardar sin ella`,
        { cause: error },
      );
    }

    const violation = uniqueViolation(error);

    if (violation === null) {
      return error;
    }

    if (violation.constraint === "articles_pkey") {
      return new ArticleAlreadyExistsError(article.id, { cause: error });
    }

    if (violation.constraint === "article_variants_sku_key") {
      const skus = article.variants.map((variant) => variant.sku);
      const { rows } = await this.session.query<{ sku: string }>(
        `select sku from ${this.own}.article_variants
          where company_id = $1 and sku = any($2::text[])`,
        [company, skus],
      );

      return new SkuAlreadyExistsError(rows[0]?.sku ?? skus[0] ?? "", {
        cause: error,
      });
    }

    // Cualquier otra clave única —el id de variante es único en todo el catálogo—
    // es una falla del almacén, no un rechazo del puerto (S9, S18).
    return new PostgresConstraintError(
      `la restricción ${violation.constraint} rechazó el artículo ${article.id}: no es un rechazo del puerto`,
      { cause: error },
    );
  }
}
