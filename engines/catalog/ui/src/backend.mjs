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
import { DEFAULT_COMPANY } from "./args.mjs";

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

function companyIdOf(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("la compañía del backend no puede estar vacía");
  }

  return value.trim();
}

function wireBackend({ name, company, catalogName, repositories, close }) {
  const { services, categories, attributes, articles } = repositories;

  return {
    name,
    company,
    ...(catalogName === undefined ? {} : { catalogName }),
    repositories: { services, categories, attributes, articles },
    commands: new ServiceCommands(services, categories, attributes, articles),
    queries: new ServiceQueries(services, categories),
    close,
  };
}

export function openMemoryBackend({ companyId = DEFAULT_COMPANY } = {}) {
  const company = companyIdOf(companyId);

  return wireBackend({
    name: "memory",
    company,
    repositories: {
      services: new InMemoryServiceRepository(company),
      categories: new InMemoryCategoryRepository(company),
      attributes: new InMemoryAttributeRepository(company),
      articles: new InMemoryArticleRepository(company),
    },
    close: async () => {},
  });
}

export async function openPostgresBackend({ companyId = DEFAULT_COMPANY } = {}) {
  const company = companyIdOf(companyId);
  const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  const catalogName = assertCatalogName(`catalog_test_ui_${suffix}`);
  const connectionString = postgresConnectionString();
  const catalog = Catalog.open({ connectionString, catalogName, companyId: company, poolSize: 4 });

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
    company,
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
  #company;

  constructor(options = {}) {
    const requested = typeof options === "string" ? options : options?.companyId;
    this.#company = companyIdOf(requested ?? DEFAULT_COMPANY);
  }

  get current() {
    if (this.#current === null) {
      throw new Error("el backend todavía no se inició");
    }

    return this.#current;
  }

  get counters() {
    return this.#counters;
  }

  get company() {
    return this.#company;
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
    const companyId = this.#company;
    const next =
      name === "postgres"
        ? await openPostgresBackend({ companyId })
        : openMemoryBackend({ companyId });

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
