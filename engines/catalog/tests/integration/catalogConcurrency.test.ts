import { describe, expect, it } from "vitest";

import Attribute from "../../src/core/domain/attribute/attribute.js";
import Category from "../../src/core/domain/category/category.js";
import { assertCatalogName, Catalog, PostgresConstraintError } from "../../src/postgres/index.js";
import { pgConnectionString, TEST_COMPANY } from "./postgresHarness.js";

/** Un sufijo propio: el catálogo de esta suite no se repite entre corridas. */
const suffix = (): string => Math.random().toString(36).slice(2, 8).padEnd(6, "0");

/** Un catálogo con sus cuatro esquemas creados, listo para escribir. */
const openCatalog = async (label: string): Promise<Catalog> => {
  const catalog = Catalog.open({
    connectionString: pgConnectionString(),
    catalogName: assertCatalogName(`catalog_test_concurrente_${label}_${suffix()}`),
    companyId: TEST_COMPANY,
    poolSize: 2,
  });

  await catalog.createSchema();

  return catalog;
};

/** Borra los esquemas del catálogo: cada prueba deja la base como la encontró. */
const dropCatalog = async (catalog: Catalog): Promise<void> => {
  await catalog.pool.query(`drop schema if exists ${catalog.schemas.join(", ")} cascade`);
};

/**
 * Una barrera de dos: las dos ramas escriben antes de mirar lo del otro.
 *
 * Sin ella la prueba sería una carrera: una rama podría terminar entera antes de que la
 * otra empiece y no probaría nada sobre dos transacciones a la vez.
 */
const twoWayBarrier = (): (() => Promise<void>) => {
  const waiting: (() => void)[] = [];

  return async (): Promise<void> => {
    const arrived = new Promise<void>((resolve) => {
      waiting.push(resolve);
    });

    if (waiting.length === 2) {
      for (const resolve of waiting) {
        resolve();
      }
    }

    await arrived;
  };
};

describe("Dos transacciones concurrentes del mismo catálogo", () => {
  it("corren en clientes distintos y no ven lo que la otra no commiteó", async () => {
    const catalog = await openCatalog("manos");
    // Dos barreras, no una: nadie vuelve de la transacción —y por lo tanto nadie commitea— antes de que
    // las dos hayan leído. Con una sola, la rama que leía primero podía volver y commitear antes del
    // `SELECT` de la otra, y entonces la otra sí veía lo commiteado: la prueba fallaba por su propio
    // tiempo, no por el motor.
    const arrivedAfterWrite = twoWayBarrier();
    const arrivedAfterRead = twoWayBarrier();

    /** Escribe su atributo, espera a la otra rama, se mira a sí misma y espera a que la otra también lea. */
    const race = async (id: string, name: string): Promise<{ pid: number; seesOther: boolean }> => {
      const other = id === "a-uno" ? "a-dos" : "a-uno";

      return catalog.transaction(async () => {
        await catalog.attributes().save(new Attribute(id, name));

        const { rows } = await catalog.session.query<{ pid: number }>(
          "select pg_backend_pid() as pid",
        );
        const pid = rows[0]?.pid ?? 0;

        await arrivedAfterWrite();

        const seesOther = (await catalog.attributes().findById(other)) !== null;

        await arrivedAfterRead();

        return { pid, seesOther };
      });
    };

    try {
      const [first, second] = await Promise.all([race("a-uno", "Uno"), race("a-dos", "Dos")]);

      // Cada transacción tomó su propia conexión del pool: no comparten cliente.
      expect(first.pid).not.toBe(second.pid);

      // Lo no commiteado de una no existe para la otra, aunque corran a la vez.
      expect(first.seesOther).toBe(false);
      expect(second.seesOther).toBe(false);

      // Y las dos escrituras quedaron guardadas.
      expect(await catalog.attributes().findById("a-uno")).not.toBeNull();
      expect(await catalog.attributes().findById("a-dos")).not.toBeNull();
    } finally {
      await dropCatalog(catalog);
      await catalog.close();
    }
  });

  it("devuelve las conexiones al pool después de una transacción fallida", async () => {
    const catalog = await openCatalog("fallida");

    try {
      await expect(
        catalog.transaction(async () => {
          await catalog.attributes().save(new Attribute("a-uno", "Uno"));
          throw new Error("corta");
        }),
      ).rejects.toThrow("corta");

      expect(catalog.pool.totalCount).toBe(catalog.pool.idleCount);
    } finally {
      await dropCatalog(catalog);
      await catalog.close();
    }
  });

  it("serializa dos reparentados que juntos cerrarían un ciclo", async () => {
    const catalog = await openCatalog("ciclo");

    try {
      await catalog.categories().save(new Category("cat-a", "A"));
      await catalog.categories().save(new Category("cat-b", "B"));

      // Las dos transacciones se abren antes de escribir: la que llega segunda al lock
      // de la jerarquía espera a que la primera commitee y recién entonces lee la
      // cadena nueva, así que ve el ciclo que la otra acaba de dejar a medias (S5).
      const ready = twoWayBarrier();

      const reparent = (id: string, parentId: string): Promise<void> =>
        catalog.transaction(async () => {
          await ready();
          await catalog.categories().save(new Category(id, id.toUpperCase(), [], { parentId }));
        });

      const results = await Promise.allSettled([
        reparent("cat-a", "cat-b"),
        reparent("cat-b", "cat-a"),
      ]);

      const rejected = results.filter((result) => result.status === "rejected");

      expect(rejected.length).toBeGreaterThan(0);

      for (const result of rejected) {
        expect((result.reason as { code?: string }).code).toBe("CATEGORY_INVALID");
      }

      // El grafo guardado queda acíclico: subir por `parentId` siempre termina.
      for (const id of ["cat-a", "cat-b"]) {
        const seen = new Set<string>();
        let current: string | null = id;

        while (current !== null) {
          expect(seen.has(current)).toBe(false);
          seen.add(current);
          current = (await catalog.categories().findById(current))?.parentId ?? null;
        }
      }
    } finally {
      await dropCatalog(catalog);
      await catalog.close();
    }
  });

  it("devuelve las conexiones al pool después de un rechazo traducido", async () => {
    const catalog = await openCatalog("traducido");

    try {
      // La categoría declara un atributo que nadie guardó: la clave foránea lo rechaza y
      // el adaptador lo nombra.
      await expect(
        catalog.categories().save(new Category("cat-ropa", "Ropa", ["a-marca"])),
      ).rejects.toBeInstanceOf(PostgresConstraintError);

      expect(catalog.pool.totalCount).toBe(catalog.pool.idleCount);
    } finally {
      await dropCatalog(catalog);
      await catalog.close();
    }
  });
});
