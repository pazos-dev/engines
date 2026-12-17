import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CompanyScopeConflictError,
  CompanyScopeError,
} from "../../src/core/application/shared/companyScopeError.js";
import Attribute from "../../src/core/domain/attribute/attribute.js";
import { Catalog, catalogSchemasOf, PostgresSession } from "../../src/postgres/index.js";
import PostgresArticleRepository from "../../src/postgres/articles/repository.js";
import PostgresAttributeRepository from "../../src/postgres/attributes/repository.js";
import PostgresCategoryRepository from "../../src/postgres/categories/repository.js";
import PostgresCompatibilityRepository from "../../src/postgres/compatibilities/repository.js";
import PostgresServiceRepository from "../../src/postgres/services/repository.js";
import { rejectionOf } from "./codeOf.js";
import {
  ALFA,
  BETA,
  countingTouches,
  openCompanyCatalogs,
  type CompanyCatalogs,
} from "./companyScopeFixture.js";

describe("Alcance de compañía en las sesiones del catálogo", () => {
  let ctx: CompanyCatalogs;

  beforeAll(async () => {
    ctx = await openCompanyCatalogs("alcance");
  });

  afterAll(async () => {
    await ctx.dropAndClose();
  });

  it("una sesión sin compañía falla cerrado en cada adaptador antes de tocar la base", async () => {
    const counter = { touches: 0 };
    const session = new PostgresSession(countingTouches(ctx.alfa.pool, counter));
    const schemas = catalogSchemasOf(ctx.catalogName);
    const attributes = new PostgresAttributeRepository(session, schemas);
    const categories = new PostgresCategoryRepository(session, schemas);
    const articles = new PostgresArticleRepository(session, schemas);
    const compatibilities = new PostgresCompatibilityRepository(session, schemas);
    const services = new PostgresServiceRepository(session, schemas);

    expect(session.company).toBeNull();

    const failures: readonly (() => Promise<unknown>)[] = [
      () => attributes.findById("a-marca"),
      () => attributes.save(new Attribute("a-x", "X")),
      () => categories.findById("cat-1"),
      () => articles.findById("p-1"),
      () => compatibilities.findById("c-1"),
      () => services.findById("s-1"),
    ];

    for (const failure of failures) {
      const error = await rejectionOf(Promise.resolve().then(failure));

      expect(error).toBeInstanceOf(CompanyScopeError);
      expect((error as { code?: string }).code).toBe("COMPANY_SCOPE_REQUIRED");
    }

    // El rechazo es anterior a cualquier conexión: el pool no se tocó.
    expect(counter.touches).toBe(0);
  });

  it("una sesión acotada no se reacota a otra compañía y sí sirve a la suya", async () => {
    await ctx.alfa.attributes().save(new Attribute("a-marca", "Marca alfa"));

    // El catálogo ya tiene su sesión acotada a alfa: no se reacota a beta.
    const direct = await rejectionOf(
      Promise.resolve().then(() =>
        Catalog.withSession(ctx.alfa.session, { catalogName: ctx.catalogName, companyId: BETA }),
      ),
    );
    expect(direct).toBeInstanceOf(CompanyScopeConflictError);
    expect((direct as { code?: string }).code).toBe("COMPANY_SCOPE_CONFLICT");

    // Una sesión cruda envuelta por `withSession` también queda acotada.
    const raw = new PostgresSession(ctx.alfa.pool);
    const scoped = Catalog.withSession(raw, { catalogName: ctx.catalogName, companyId: ALFA });
    const wrapped = await rejectionOf(
      Promise.resolve().then(() =>
        Catalog.withSession(scoped.session, { catalogName: ctx.catalogName, companyId: BETA }),
      ),
    );
    expect(wrapped).toBeInstanceOf(CompanyScopeConflictError);
    expect((wrapped as { code?: string }).code).toBe("COMPANY_SCOPE_CONFLICT");

    // Con la misma compañía, las dos formas funcionan y leen lo de alfa.
    const same = Catalog.withSession(ctx.alfa.session, {
      catalogName: ctx.catalogName,
      companyId: ALFA,
    });
    const again = Catalog.withSession(scoped.session, {
      catalogName: ctx.catalogName,
      companyId: ALFA,
    });

    expect((await same.attributes().findById("a-marca"))?.name).toBe("Marca alfa");

    await again.attributes().save(new Attribute("a-marca", "Marca alfa por sesión"));

    expect((await ctx.alfa.attributes().findById("a-marca"))?.name).toBe("Marca alfa por sesión");
  });
});
