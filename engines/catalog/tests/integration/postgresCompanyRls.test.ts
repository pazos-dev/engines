import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import Attribute from "../../src/core/domain/attribute/attribute.js";
import Category from "../../src/core/domain/category/category.js";
import {
  Catalog,
  catalogDomains,
  PostgresSession,
  schemaNameOf,
  schemaNamesOf,
} from "../../src/postgres/index.js";
import { rejectionOf } from "./codeOf.js";
import { ALFA, BETA, openCompanyCatalogs, type CompanyCatalogs } from "./companyScopeFixture.js";

/** Un sufijo propio: el rol y los esquemas de esta suite no se repiten entre corridas. */
const suffix = (): string => Math.random().toString(36).slice(2, 8).padEnd(6, "0");

/** Las catorce tablas de los cinco dominios, agrupadas por el dominio de su esquema. */
const tablesByDomain: Readonly<Record<string, readonly string[]>> = {
  attributes: ["attributes"],
  categories: ["categories", "category_attributes"],
  articles: ["articles", "article_values", "article_variants", "article_variant_values"],
  compatibilities: ["compatibilities", "compatibility_targets"],
  services: [
    "services",
    "service_variants",
    "service_variant_targets",
    "service_spare_categories",
    "service_spare_parts",
  ],
};

/** Comprueba que la conexión pueda crear un rol: si no, el test no puede medir RLS. */
const assertCanCreateRole = async (pool: Pool): Promise<void> => {
  const { rows } = await pool.query<{ rolsuper: boolean | null }>(
    "select rolsuper from pg_roles where rolname = current_user",
  );

  if (rows[0]?.rolsuper !== true) {
    throw new Error(
      "la prueba de RLS necesita crear un rol de aplicación: apuntá CATALOG_PG_URL a una base donde el usuario sea superusuario",
    );
  }
};

/** Los privilegios del rol: uso de los esquemas y DML sobre las catorce tablas. */
const grantRole = async (pool: Pool, role: string, catalogName: string): Promise<void> => {
  const schemas = schemaNamesOf(catalogName);
  const tables = catalogDomains.flatMap((domain) =>
    (tablesByDomain[domain] ?? []).map((table) => `${schemaNameOf(catalogName, domain)}.${table}`),
  );

  await pool.query(`grant usage on schema ${schemas.join(", ")} to ${role}`);
  await pool.query(`grant select, insert, update, delete on ${tables.join(", ")} to ${role}`);

  // Las dos tablas con `bigserial` usan su secuencia en cada alta.
  for (const schema of schemas) {
    await pool.query(`grant usage, select on all sequences in schema ${schema} to ${role}`);
  }
};

const errorCodeOf = async (promise: Promise<unknown>): Promise<string | undefined> => {
  const error = await rejectionOf(promise);

  return (error as { code?: string } | null)?.code;
};

describe("Política RLS con rol no dueño en el catálogo", () => {
  let ctx: CompanyCatalogs;
  let role = "";

  beforeAll(async () => {
    ctx = await openCompanyCatalogs("rls");
    await assertCanCreateRole(ctx.alfa.pool);
    role = `catalog_rls_${suffix()}`;
    await ctx.alfa.pool.query(`create role ${role} nologin`);
  });

  afterAll(async () => {
    const dropAll = async (): Promise<void> => {
      await ctx.alfa.pool.query(`drop schema if exists ${ctx.alfa.schemas.join(", ")} cascade`);

      if (role !== "") {
        await ctx.alfa.pool.query(`drop owned by ${role} cascade`);
        await ctx.alfa.pool.query(`drop role ${role}`);
      }
    };

    try {
      await dropAll();
    } finally {
      await ctx.dropAndClose();
    }
  });

  beforeEach(async () => {
    await ctx.alfa.createSchema();
    // Los `grant` viven en las tablas: el reinicio del esquema los borra y se rehacen.
    await grantRole(ctx.alfa.pool, role, ctx.catalogName);
  });

  /** Siembra un atributo y una categoría en cada compañía como superusuario. */
  const seedBoth = async (): Promise<void> => {
    for (const [company, label] of [
      [ALFA, "alfa"],
      [BETA, "beta"],
    ] as const) {
      const catalog = Catalog.withPool(ctx.alfa.pool, {
        catalogName: ctx.catalogName,
        companyId: company,
      });

      await catalog.attributes().save(new Attribute("a-marca", `Marca ${label}`));
      await catalog.categories().save(new Category("cat-1", `Ropa ${label}`, ["a-marca"]));
    }
  };

  const scoped = (companyId: string): Catalog =>
    Catalog.withPool(ctx.alfa.pool, { catalogName: ctx.catalogName, companyId });

  it("las catorce tablas tienen company_id, RLS forzada y una política", async () => {
    const { rows } = await ctx.alfa.pool.query<{
      schema: string;
      table: string;
      has_company: boolean;
      rls: boolean;
      forced: boolean;
      policies: number;
    }>(
      `select n.nspname as schema, c.relname as table,
              exists (
                select 1 from pg_attribute a
                 where a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped
              ) as has_company,
              c.relrowsecurity as rls,
              c.relforcerowsecurity as forced,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1::text[]) and c.relkind = 'r'
        order by n.nspname, c.relname`,
      [ctx.alfa.schemas as string[]],
    );

    const expected = catalogDomains.flatMap((domain) =>
      (tablesByDomain[domain] ?? []).map(
        (table) => `${schemaNameOf(ctx.catalogName, domain)}.${table}`,
      ),
    );

    expect(rows.map((row) => `${row.schema}.${row.table}`).toSorted()).toEqual(expected.toSorted());

    for (const row of rows) {
      expect(row.has_company).toBe(true);
      expect(row.rls).toBe(true);
      expect(row.forced).toBe(true);
      expect(row.policies).toBe(1);
    }
  });

  it("sin app.company_id el rol no lee ninguna fila y el alta se rechaza con 42501", async () => {
    await seedBoth();
    const raw = new PostgresSession(ctx.alfa.pool);
    const attributes = `${schemaNameOf(ctx.catalogName, "attributes")}.attributes`;
    const services = `${schemaNameOf(ctx.catalogName, "services")}.services`;

    const counts = await raw.transaction(async () => {
      await raw.query(`set local role ${role}`);
      const fromAttributes = await raw.query<{ n: number }>(
        `select count(*)::int as n from ${attributes}`,
      );
      const fromServices = await raw.query<{ n: number }>(
        `select count(*)::int as n from ${services}`,
      );

      return { attributes: fromAttributes.rows[0]?.n, services: fromServices.rows[0]?.n };
    });

    expect(counts).toEqual({ attributes: 0, services: 0 });

    const insert = raw.transaction(async () => {
      await raw.query(`set local role ${role}`);
      await raw.query(
        `insert into ${attributes} (company_id, id, name, creates_variant)
         values ($1, 'a-sin-empresa', 'Sin empresa', false)`,
        [ALFA],
      );
    });

    expect(await errorCodeOf(insert)).toBe("42501");

    const { rows } = await ctx.alfa.pool.query<{ n: number }>(
      `select count(*)::int as n from ${attributes} where id = 'a-sin-empresa'`,
    );

    expect(rows[0]?.n).toBe(0);
  });

  it("con una sesión acotada el rol lee y escribe sólo las filas de su compañía", async () => {
    await seedBoth();
    const attributes = `${schemaNameOf(ctx.catalogName, "attributes")}.attributes`;
    const beta = scoped(BETA);

    const read = await beta.transaction(async () => {
      await beta.session.query(`set local role ${role}`);
      const grouped = await beta.session.query<{ company_id: string; n: number }>(
        `select company_id, count(*)::int as n from ${attributes} group by company_id`,
      );

      return grouped.rows;
    });

    expect(read).toEqual([{ company_id: BETA, n: 1 }]);

    // Escrituras propias con los adaptadores: el catálogo abre la transacción con
    // `app.company_id` fijado y el rol puesto adentro sigue vigente.
    await beta.transaction(async () => {
      await beta.session.query(`set local role ${role}`);
      await beta.attributes().save(new Attribute("a-nuevo", "Nuevo"));
      await beta.attributes().save(new Attribute("a-marca", "Marca beta nueva"));
      await beta.attributes().remove("a-nuevo");
    });

    const stillThere = await ctx.alfa.pool.query<{ company_id: string; id: string; name: string }>(
      `select company_id, id, name from ${attributes} order by company_id, id`,
    );

    expect(stillThere.rows).toEqual([
      { company_id: ALFA, id: "a-marca", name: "Marca alfa" },
      { company_id: BETA, id: "a-marca", name: "Marca beta nueva" },
    ]);

    // Un `update` sin `where company_id` no alcanza a la otra compañía: la política
    // es la red que acota.
    const touched = await beta.transaction(async () => {
      await beta.session.query(`set local role ${role}`);
      const written = await beta.session.query(`update ${attributes} set name = 'hackeado'`);

      return written.rowCount;
    });

    expect(touched).toBe(1);

    const afterHack = await ctx.alfa.pool.query<{ company_id: string; name: string }>(
      `select company_id, name from ${attributes} order by company_id`,
    );

    expect(afterHack.rows).toEqual([
      { company_id: ALFA, name: "Marca alfa" },
      { company_id: BETA, name: "hackeado" },
    ]);

    // El alta con `company_id` ajeno la rechaza la política `with check`.
    const foreignRow = beta.transaction(async () => {
      await beta.session.query(`set local role ${role}`);
      await beta.session.query(
        `insert into ${attributes} (company_id, id, name, creates_variant)
         values ($1, 'a-ajena', 'Ajena', false)`,
        [ALFA],
      );
    });

    expect(await errorCodeOf(foreignRow)).toBe("42501");
  });
});
