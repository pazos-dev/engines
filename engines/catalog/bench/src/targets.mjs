// Adaptadores sobre los que corre el bench: memoria y Postgres real. Cada target
// expone los repositorios, los comandos y las consultas del motor de servicios.
import { ServiceCommands, ServiceQueries } from "../../dist/index.js";
import {
  InMemoryArticleRepository,
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
  InMemoryCompatibilityRepository,
  InMemoryServiceRepository,
} from "../../dist/infrastructure/index.js";
import { assertCatalogName, Catalog } from "../../dist/postgres/index.js";
import { BENCH_COMPANY } from "./data.mjs";

export const DEFAULT_POSTGRES_URL = "postgresql://postgres:postgres@127.0.0.1:5432/postgres";

export function postgresConnectionString() {
  return process.env.CATALOG_PG_URL ?? DEFAULT_POSTGRES_URL;
}

/** Muestra host y base sin la clave de la URL. */
function describeUrl(connectionString) {
  try {
    const url = new URL(connectionString);

    return `${url.host}${url.pathname}`;
  } catch {
    return "la URL configurada";
  }
}

function wireTarget({ kind, catalogName, companyId, repositories, close }) {
  const { services, categories, attributes, articles } = repositories;

  return {
    kind,
    catalogName,
    companyId,
    ...repositories,
    commands: new ServiceCommands(services, categories, attributes, articles),
    queries: new ServiceQueries(services, categories),
    close,
  };
}

export function createMemoryTarget({ companyId = BENCH_COMPANY } = {}) {
  const attributes = new InMemoryAttributeRepository(companyId);
  const categories = new InMemoryCategoryRepository(companyId);
  const articles = new InMemoryArticleRepository(companyId);
  const compatibilities = new InMemoryCompatibilityRepository(companyId);
  const services = new InMemoryServiceRepository(companyId);

  return wireTarget({
    kind: "memory",
    catalogName: "memory",
    companyId,
    repositories: { attributes, categories, articles, compatibilities, services },
    close: async () => {},
  });
}

export async function createPostgresTarget({
  connectionString = postgresConnectionString(),
  poolSize = 16,
  companyId = BENCH_COMPANY,
} = {}) {
  const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  const catalogName = assertCatalogName(`catalog_test_bench_${suffix}`);
  const catalog = Catalog.open({ connectionString, catalogName, companyId, poolSize });

  try {
    await catalog.createSchema();
  } catch (error) {
    await catalog.close().catch(() => {});

    throw new Error(
      `No se pudo preparar Postgres en ${describeUrl(connectionString)}: ${error.message}. ` +
        "Revisa CATALOG_PG_URL y que el servidor este escuchando.",
      { cause: error },
    );
  }

  const repositories = {
    attributes: catalog.attributes(),
    categories: catalog.categories(),
    articles: catalog.articles(),
    compatibilities: catalog.compatibilities(),
    services: catalog.services(),
  };

  return wireTarget({
    kind: "postgres",
    catalogName,
    companyId,
    repositories,
    close: async () => {
      await catalog.close();
    },
  });
}
