// Backend activo de la UI: memoria o Postgres, con la base sembrada y el motor.
import { ServiceCommands, ServiceQueries } from "../../dist/index.js";
import {
  InMemoryArticleRepository,
  InMemoryAttributeRepository,
  InMemoryCategoryRepository,
  InMemoryServiceRepository,
} from "../../dist/infrastructure/index.js";
import { assertCatalogName, Catalog } from "../../dist/postgres/index.js";
import { seedBaseCatalog } from "../../bench/src/seedCatalog.mjs";

export const DEFAULT_POSTGRES_URL = "postgresql://postgres:postgres@127.0.0.1:5432/postgres";

export function postgresConnectionString() {
  return process.env.CATALOG_PG_URL ?? DEFAULT_POSTGRES_URL;
}

function describeUrl(connectionString) {
  try {
    const url = new URL(connectionString);

    return `${url.host}${url.pathname}`;
  } catch {
    return "la URL configurada";
  }
}

function wireBackend({ name, catalogName, repositories, close }) {
  const { services, categories, attributes, articles } = repositories;

  return {
    name,
    ...(catalogName === undefined ? {} : { catalogName }),
    repositories: { services, categories, attributes, articles },
    commands: new ServiceCommands(services, categories, attributes, articles),
    queries: new ServiceQueries(services, categories),
    close,
  };
}

export function openMemoryBackend() {
  return wireBackend({
    name: "memory",
    repositories: {
      services: new InMemoryServiceRepository(),
      categories: new InMemoryCategoryRepository(),
      attributes: new InMemoryAttributeRepository(),
      articles: new InMemoryArticleRepository(),
    },
    close: async () => {},
  });
}

export async function openPostgresBackend() {
  const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  const catalogName = assertCatalogName(`catalog_test_ui_${suffix}`);
  const connectionString = postgresConnectionString();
  const catalog = Catalog.open({ connectionString, catalogName, poolSize: 4 });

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

  return wireBackend({
    name: "postgres",
    catalogName,
    repositories: {
      services: catalog.services(),
      categories: catalog.categories(),
      attributes: catalog.attributes(),
      articles: catalog.articles(),
    },
    close: async () => {
      await catalog.close();
    },
  });
}

const emptyCounters = () => ({ service: 0, article: 0, category: 0, attribute: 0 });

/** Backend activo con sus contadores de siembra; cambiar o reiniciar los reinicia. */
export class BackendManager {
  #current = null;
  #counters = emptyCounters();

  get current() {
    if (this.#current === null) {
      throw new Error("el backend todavía no se inició");
    }

    return this.#current;
  }

  get counters() {
    return this.#counters;
  }

  async start(name) {
    await this.#replace(name);
  }

  async switchTo(name) {
    await this.#replace(name);
  }

  async reset() {
    await this.#replace(this.current.name);
  }

  async close() {
    const current = this.#current;
    this.#current = null;

    if (current !== null) {
      await current.close().catch(() => {});
    }
  }

  async #replace(name) {
    const next = name === "postgres" ? await openPostgresBackend() : openMemoryBackend();

    try {
      await seedBaseCatalog(next.repositories);
    } catch (error) {
      await next.close().catch(() => {});
      throw error;
    }

    const previous = this.#current;
    this.#current = next;
    this.#counters = emptyCounters();

    if (previous !== null) {
      await previous.close().catch(() => {});
    }
  }
}
