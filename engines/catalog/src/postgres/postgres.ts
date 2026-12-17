import type { Pool } from "pg";

import type ArticleRepository from "../core/domain/article/articleRepository.js";
import type AttributeRepository from "../core/domain/attribute/attributeRepository.js";
import type CategoryRepository from "../core/domain/category/categoryRepository.js";
import type CompatibilityRepository from "../core/domain/compatibility/compatibilityRepository.js";
import type ServiceRepository from "../core/application/service/serviceRepository.js";
import CompanyId from "../core/domain/shared/companyId.js";
import createSchema, { assertCatalogName, type CreateSchemaOptions } from "./createSchema.js";
import PostgresArticleRepository from "./articles/repository.js";
import PostgresAttributeRepository from "./attributes/repository.js";
import PostgresCategoryRepository from "./categories/repository.js";
import PostgresCompatibilityRepository from "./compatibilities/repository.js";
import PostgresServiceRepository from "./services/repository.js";
import { catalogSchemasOf } from "./schemas/index.js";
import PostgresSession from "./session.js";

/**
 * Acceso a los adaptadores de PostgreSQL: una clase con métodos estáticos que
 * devuelven la implementación del puerto (S5).
 *
 * Cada adaptador recibe el nombre del catálogo y lo convierte en sus cinco esquemas
 * —`<base>_articles`, `<base>_categories`, …—, que son los que nombran sus sentencias:
 * el catálogo lo elige el adaptador y no el `search_path` del pool. `Catalog` es
 * la puerta de entrada que arma ese pool y este acceso; `createSchema` crea los
 * esquemas y comprueba que el pool los resuelva antes de borrar: si no coincide, falla
 * en vez de escribir en otro lado (S16).
 *
 * Cada método arma la sesión de su adaptador sobre el pool que recibe y la acota a la
 * compañía que se entrega al armarlo: los adaptadores leen el alcance de la sesión
 * (S6). Compartir una sesión entre adaptadores —para que dos escrituras caigan en la
 * misma transacción— es lo que hace quien los pide todos juntos: `Catalog`.
 */
export default class Postgres {
  /**
   * El repositorio de artículos sobre el pool.
   *
   * `catalogName` es el nombre base de los esquemas y se valida acá, una sola vez,
   * porque sus esquemas se interpolan en las sentencias. `companyId` es la compañía del
   * alcance: se valida y queda en la sesión, de donde la lee el adaptador.
   */
  static articles(pool: Pool, catalogName: string, companyId: string): ArticleRepository {
    const company = new CompanyId(companyId);

    return new PostgresArticleRepository(
      new PostgresSession(pool, { companyId: company.value }),
      catalogSchemasOf(assertCatalogName(catalogName)),
    );
  }

  /** El repositorio de categorías sobre el pool; ver `articles` para el catálogo y la compañía. */
  static categories(pool: Pool, catalogName: string, companyId: string): CategoryRepository {
    const company = new CompanyId(companyId);

    return new PostgresCategoryRepository(
      new PostgresSession(pool, { companyId: company.value }),
      catalogSchemasOf(assertCatalogName(catalogName)),
    );
  }

  /** El repositorio de atributos sobre el pool; ver `articles` para el catálogo y la compañía. */
  static attributes(pool: Pool, catalogName: string, companyId: string): AttributeRepository {
    const company = new CompanyId(companyId);

    return new PostgresAttributeRepository(
      new PostgresSession(pool, { companyId: company.value }),
      catalogSchemasOf(assertCatalogName(catalogName)),
    );
  }

  /** El repositorio de compatibilidades; ver `articles` para el catálogo y la compañía. */
  static compatibilities(
    pool: Pool,
    catalogName: string,
    companyId: string,
  ): CompatibilityRepository {
    const company = new CompanyId(companyId);

    return new PostgresCompatibilityRepository(
      new PostgresSession(pool, { companyId: company.value }),
      catalogSchemasOf(assertCatalogName(catalogName)),
    );
  }

  /** El repositorio de servicios sobre el pool; ver `articles` para el catálogo y la compañía. */
  static services(pool: Pool, catalogName: string, companyId: string): ServiceRepository {
    const company = new CompanyId(companyId);

    return new PostgresServiceRepository(
      new PostgresSession(pool, { companyId: company.value }),
      catalogSchemasOf(assertCatalogName(catalogName)),
    );
  }

  /**
   * Borra los esquemas del catálogo si existen y los crea de nuevo, enteros (S7).
   *
   * No es una migración: es el reinicio de una base de prueba. Sobre una base con
   * datos reales, esto borra todo, así que sólo se permite en catálogos
   * `catalog_test_*` o con `confirmDestructiveReset` explícito (S16).
   */
  static createSchema(
    pool: Pool,
    catalogName: string,
    options: CreateSchemaOptions = {},
  ): Promise<readonly string[]> {
    return createSchema(pool, catalogName, options);
  }
}
