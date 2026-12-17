import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { catalogDomains, scriptsOf } from "../../src/postgres/schemas/index.js";
import { generatedScripts } from "../../src/postgres/schemas/sql.generated.js";

const run = promisify(execFile);

/** La raíz del repositorio: de `test/postgres/` se suben dos niveles. */
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** Todos los scripts del catálogo, en el orden en que los aplica `createSchema`. */
const everyScript = catalogDomains.flatMap((domain) => scriptsOf(domain));

describe("DDL generado desde los .sql de cada dominio", () => {
  it("cubre los cinco dominios y ninguno queda vacío", () => {
    expect(Object.keys(generatedScripts)).toEqual([
      "attributes",
      "categories",
      "articles",
      "compatibilities",
      "services",
    ]);

    for (const domain of catalogDomains) {
      const scripts = scriptsOf(domain);

      expect(scripts.length).toBeGreaterThan(0);

      for (const script of scripts) {
        expect(script.trim()).not.toBe("");
      }
    }
  });

  it("no publica triggers ni vistas: sólo tablas, índices y la función de la política de RLS", () => {
    // S4/S6: la estructura queda lista, pero nada nuevo se crea en la base salvo la
    // función que leen las políticas de RLS, que vive en el primer esquema que se crea.
    for (const script of everyScript) {
      expect(script).not.toMatch(/create\s+(or\s+replace\s+)?(trigger|view)\b/i);
    }

    const functionsOf = (script: string): readonly string[] =>
      [...script.matchAll(/create\s+(?:or\s+replace\s+)?function\s+([a-z_][a-z0-9_]*)/gi)].map(
        (match) => match[1] ?? "",
      );

    for (const domain of catalogDomains) {
      const functions = scriptsOf(domain).flatMap(functionsOf);

      // La única función permitida es `current_company` en el esquema de atributos, el
      // primero que se crea: los demás la resuelven por `search_path`.
      expect(functions).toEqual(domain === "attributes" ? ["current_company"] : []);
    }
  });

  it("está al día con los .sql", async () => {
    // Si alguien edita un `.sql` y no regenera, la base quedaría con el DDL viejo.
    const { stdout } = await run("node", ["scripts/generate-sql.mjs", "--check"], {
      cwd: repoRoot,
      timeout: 30_000,
    });

    expect(stdout).toMatch(/al día/);
  });
});
