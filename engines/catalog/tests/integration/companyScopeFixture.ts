import type { Pool } from "pg";

import ArticleCommands from "../../src/core/application/article/articleCommands.js";
import ServiceCommands from "../../src/core/application/service/serviceCommands.js";
import Article from "../../src/core/domain/article/article.js";
import type Category from "../../src/core/domain/category/category.js";
import Compatibility from "../../src/core/domain/compatibility/compatibility.js";
import Service from "../../src/core/domain/service/service.js";
import { assertCatalogName, Catalog } from "../../src/postgres/index.js";
import { pgConnectionString } from "./postgresHarness.js";

/** Las dos compañías de las suites de aislamiento. */
export const ALFA = "alfa";
export const BETA = "beta";

/** Un sufijo propio: los catálogos de estas suites no se repiten entre corridas. */
const suffix = (): string => Math.random().toString(36).slice(2, 8).padEnd(6, "0");

export interface CompanyCatalogs {
  readonly catalogName: string;
  readonly alfa: Catalog;
  readonly beta: Catalog;
  /** Borra los esquemas de prueba y cierra el pool: la base queda como estaba. */
  dropAndClose(): Promise<void>;
}

/**
 * Dos catálogos sobre el mismo pool y el mismo juego de esquemas, uno por compañía.
 *
 * `alfa` abre el pool y crea los esquemas; `beta` lo comparte con `withPool`, así que
 * las dos compañías escriben en las mismas tablas y sólo las separa `company_id`.
 */
export const openCompanyCatalogs = async (label: string): Promise<CompanyCatalogs> => {
  const catalogName = assertCatalogName(`catalog_test_empresas_${label}_${suffix()}`);
  const alfa = Catalog.open({
    connectionString: pgConnectionString(),
    catalogName,
    companyId: ALFA,
    poolSize: 4,
  });

  await alfa.createSchema();

  const beta = Catalog.withPool(alfa.pool, { catalogName, companyId: BETA });

  return {
    catalogName,
    alfa,
    beta,
    async dropAndClose(): Promise<void> {
      await beta.close();
      await alfa.pool.query(`drop schema if exists ${alfa.schemas.join(", ")} cascade`);
      await alfa.close();
    },
  };
};

/**
 * El mismo pool contando si alguien lo tocó.
 *
 * Es la forma de probar que un rechazo por falta de compañía llega antes de abrir
 * una conexión y no después de consultar.
 */
export const countingTouches = (pool: Pool, counter: { touches: number }): Pool =>
  new Proxy(pool, {
    get(target, property, receiver) {
      if (property === "connect" || property === "query") {
        const value = Reflect.get(target, property, receiver) as (...args: unknown[]) => unknown;

        return (...args: unknown[]) => {
          counter.touches += 1;

          return value.apply(target, args);
        };
      }

      const value: unknown = Reflect.get(target, property, receiver);

      return typeof value === "function" ? value.bind(target) : value;
    },
  });

/** Un artículo simple con una sola variante: el mínimo que acepta el dominio. */
export const simpleArticle = (id: string, sku: string, category: Category): Article =>
  new Article({
    id,
    name: `Artículo ${id}`,
    category,
    attributes: [],
    variants: [{ id: `v-${id}`, name: "Única", sku, attributes: [] }],
  });

/** Un enunciado de compatibilidad con el objetivo pedido. */
export const statementOf = (
  id: string,
  effect: "include" | "exclude",
  target: readonly { attributeId: string; value: string }[],
  articleId = "p-1",
): Compatibility => new Compatibility({ id, articleId, effect, target });

/** Un servicio sin hijos, listo para probar la referencia a una categoría ajena. */
export const bareService = (id: string, categoryId: string): Service =>
  new Service({ id, name: `Servicio ${id}`, categoryId });

/** Los casos de uso de artículo armados con los puertos de un catálogo. */
export const articleCommandsOf = (catalog: Catalog): ArticleCommands =>
  new ArticleCommands(
    catalog.articles(),
    catalog.categories(),
    catalog.attributes(),
    catalog.compatibilities(),
  );

/** Los casos de uso de servicio armados con los puertos de un catálogo. */
export const serviceCommandsOf = (catalog: Catalog): ServiceCommands =>
  new ServiceCommands(
    catalog.services(),
    catalog.categories(),
    catalog.attributes(),
    catalog.articles(),
  );
