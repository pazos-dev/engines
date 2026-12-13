import type { PermissionCatalog } from "../../domain/permission/index.js";
import { AuthorizationError } from "./errors.js";
import { SyncRules } from "./sync-rules.js";
import type {
  PermissionInsertion,
  PermissionSyncPlan,
  PermissionUpdate,
  StoredPermissionRow,
} from "./sync-plan.js";

/**
 * La sincronizacion del catalogo con la tabla `permission` (D28), primera mitad: decidir que cambia.
 *
 * El catalogo es lo que el host registra al construir el motor; la tabla es lo que quedo de arranques
 * anteriores. Entre los dos hay cuatro cosas posibles:
 *
 * - `insert`: la clave esta registrada y la tabla no la tiene;
 * - `update`: la fila esta y no coincide con el catalogo —`disableable`, la clave que reemplaza, o un
 *   `retired` de una clave que volvio a registrarse—;
 * - `retire`: la tabla tiene una clave que el catalogo ya no registra. **No se borra** (D21): queda
 *   retirada, no concede nada y no se puede volver a asignar;
 * - `reassign`: una clave retirada cuya entrada declara `replaces`, asi que sus asignaciones migran a
 *   la clave nueva en la misma transaccion (T14).
 *
 * Es una funcion del catalogo y de las filas, sin puertos, sin reloj y sin base: lo unico que hace es
 * decir que habria que escribir. Por eso se puede probar entero sin un motor de base de datos.
 *
 * Idempotente por construccion (D42): correrlo dos veces contra una tabla ya sincronizada devuelve un
 * plan vacio. La unica excepcion es `reassign`, que se repite mientras la clave retirada siga en la
 * tabla, porque reintentar una migracion que fallo a mitad de camino es justamente lo que hace falta.
 */
export class PlanPermissionSync {
  private constructor() {}

  static execute(
    catalog: PermissionCatalog,
    stored: readonly StoredPermissionRow[],
  ): PermissionSyncPlan {
    const rows = readStoredRows(stored);
    const replacements = replacementsOf(catalog, rows);
    const replacedKey = new Map([...replacements].map(([from, to]) => [to, from]));
    // `catalog.keys()` ya viene ordenado: el plan sale determinista sin ordenar dos veces.
    const decisions = catalog.keys().map((key) => ({
      key,
      row: rows.get(key),
      disableable: catalog.canDisable(key),
      replaces: replacedKey.get(key),
    }));

    const insert: PermissionInsertion[] = decisions
      .filter((decision) => SyncRules.decidesInsert(decision.row))
      .map((decision) => insertion(decision.key, decision.disableable, decision.replaces));

    const update: PermissionUpdate[] = decisions
      .filter((decision) =>
        SyncRules.decidesUpdate(decision.row, decision.disableable, decision.replaces),
      )
      .map((decision) => updateOf(decision.key, decision.disableable, decision.replaces));

    return Object.freeze({
      insert: Object.freeze(insert),
      update: Object.freeze(update),
      retire: Object.freeze(
        [...rows.values()]
          .filter((row) => SyncRules.decidesRetire(catalog, row))
          .map((row) => row.key)
          .toSorted(),
      ),
      reassign: Object.freeze(
        [...replacements]
          .map(([from, to]) => Object.freeze({ from, to }))
          .toSorted((left, right) => left.from.localeCompare(right.from)),
      ),
    });
  }
}

/** Las filas por clave. Una clave repetida no se planifica: serian dos ordenes para la misma fila. */
function readStoredRows(stored: readonly StoredPermissionRow[]): Map<string, StoredPermissionRow> {
  if (!Array.isArray(stored)) {
    throw AuthorizationError.invalidStoredRow(stored);
  }

  const rows = new Map<string, StoredPermissionRow>();

  for (const entry of stored) {
    const row = readStoredRow(entry);

    if (rows.has(row.key)) {
      throw AuthorizationError.duplicateStoredKey(row.key);
    }

    rows.set(row.key, row);
  }

  return rows;
}

/**
 * Una fila, validada entera antes de usarse (L13).
 *
 * `status` y `disableable` no tienen default: una fila de la base siempre los trae, y adivinar uno
 * —`active`, por ejemplo— convertiria una clave retirada en una que vuelve a conceder.
 */
function readStoredRow(entry: unknown): StoredPermissionRow {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw AuthorizationError.invalidStoredRow(entry);
  }

  const row = entry as Record<string, unknown>;
  const key = textOf(row.key);

  if (key === undefined || (row.status !== "active" && row.status !== "retired")) {
    throw AuthorizationError.invalidStoredRow(entry);
  }

  if (typeof row.disableable !== "boolean") {
    throw AuthorizationError.invalidStoredRow(entry);
  }

  if (row.replaces === undefined) {
    return { key, status: row.status, disableable: row.disableable };
  }

  const replaces = textOf(row.replaces);

  if (replaces === undefined) {
    throw AuthorizationError.invalidStoredRow(entry);
  }

  return { key, status: row.status, disableable: row.disableable, replaces };
}

/**
 * Las claves retiradas que la tabla tiene y que el catalogo reclama como reemplazadas: `from` es la
 * clave vieja, `to` la registrada que la reemplaza.
 *
 * Se recorren las filas guardadas y no el catalogo porque el catalogo no puede enumerar sus retiros:
 * los expone por `replacementFor(claveRetirada)`, una clave a la vez. La fila retirada existe porque
 * un arranque anterior la inserto antes de que el host dejara de registrarla.
 */
function replacementsOf(
  catalog: PermissionCatalog,
  rows: ReadonlyMap<string, StoredPermissionRow>,
): Map<string, string> {
  const replacements = new Map<string, string>();

  for (const row of rows.values()) {
    if (catalog.has(row.key)) {
      continue;
    }

    const replacement = catalog.replacementFor(row.key);

    if (replacement !== undefined) {
      replacements.set(row.key, replacement.value);
    }
  }

  return replacements;
}

function insertion(
  key: string,
  disableable: boolean,
  replaces: string | undefined,
): PermissionInsertion {
  return replaces === undefined
    ? Object.freeze({ key, disableable })
    : Object.freeze({ key, disableable, replaces });
}

function updateOf(
  key: string,
  disableable: boolean,
  replaces: string | undefined,
): PermissionUpdate {
  const target = { key, status: "active", disableable } as const;

  return replaces === undefined ? Object.freeze(target) : Object.freeze({ ...target, replaces });
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
