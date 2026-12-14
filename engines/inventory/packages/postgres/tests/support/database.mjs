import { Pool } from "pg";

import { ensureDatabase } from "../../scripts/ensure-database.mjs";
import { readSchemaSql } from "../../scripts/schema-sql.mjs";

// La base de los contratos es descartable: `schema.sql` la reconstruye entera y cada caso arranca
// vacio. Las migraciones son para la base que ya existe —`scripts/migrate.mjs`—, no para esta. El
// cliente no entiende `\ir`, asi que el texto lo arma el lector de `schema/` en el mismo orden que
// `psql -f`.

export const databaseUrl = ensureDatabase();

/**
 * El rol de las pruebas: el cluster descartable se crea con `--auth=trust` y su usuario es el
 * superusuario del cluster, que esquiva las politicas de fila incluso con `force`.
 *
 * Con `force` el dueno de las tablas deja de esquivarlas (S1), asi que la siembra y el mantenimiento
 * de un despliegue corren con un rol explicito que declara `bypassrls`; el superusuario del cluster de
 * pruebas hace ese papel aca, y `tests/rls-force.test.mjs` mide las dos cosas: que el dueno quede
 * sujeto a las politicas y que el rol de mantenimiento siga sembrando. Las suites de puertos miden el
 * adaptador y no la politica, asi que lo apagan; las que miden la red —`application-role`, `isolation`,
 * `isolation-app-role`— arman su propia conexion y deciden por caso. En un despliegue este valor
 * significa quedarse sin la segunda capa de aislamiento.
 */
export const TEST_APPLICATION_ROLE = "not-checked";

let schemaApplied = false;

/**
 * Un pool contra la base de los contratos.
 *
 * `max` existe para la prueba de aislamiento: con un solo cliente, dos empresas caen en la misma
 * conexion y una variable que quedara pegada al pool se nota. Con el default, `pg` reparte y el caso
 * no mediria nada.
 */
export function createPool(max = 8) {
  return new Pool({ connectionString: databaseUrl, max });
}

/**
 * Aplica `schema.sql` una vez por proceso. Si la base no responde, falla con lo que hay que hacer:
 * un adaptador sin sus contratos corriendo no esta verificado, y saltear las pruebas seria mentir.
 */
export async function ensureSchema(pool) {
  if (schemaApplied) return;

  try {
    await pool.query(readSchemaSql());
  } catch (error) {
    throw new Error(
      `no se pudo aplicar schema.sql en ${databaseUrl}: ${error.message}\n` +
        "Define DATABASE_URL apuntando a una base descartable, o deja que el paquete levante la suya: " +
        "con el Postgres del sistema instalado, la primera corrida crea un cluster en /tmp/inventory-pg.",
      { cause: error },
    );
  }

  schemaApplied = true;
}

export async function resetDatabase(pool) {
  await ensureSchema(pool);
  await pool.query(
    "truncate warehouse, location, movement, stock, stock_minimum, reservation restart identity cascade",
  );
}
