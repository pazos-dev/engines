import { WorkOrderPostgresError } from "../errors.js";

/** Rango que `timestamptz` y el formato ISO de cuatro cifras representan sin ambiguedad. */
// Date.UTC toma los anios 0 a 99 como 1900 a 1999.
const MIN_INSTANT = Date.parse("0001-01-01T00:00:00.000Z");
const MAX_INSTANT = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** Instante a guardar; fuera de rango falla en vez de guardar otra cosa. */
export function encodeInstant(value: Date | number | string): string {
  const instant = new Date(value);
  if (!(instant.getTime() >= MIN_INSTANT && instant.getTime() <= MAX_INSTANT)) {
    throw WorkOrderPostgresError.invalidStoredValue("instant", "outside years 1 to 9999");
  }
  return instant.toISOString();
}

/** Cota de una busqueda: fuera del rango guardable equivale a no acotar. */
export function encodeBound(value: Date): string {
  if (value.getTime() < MIN_INSTANT) return "-infinity";
  return value.getTime() > MAX_INSTANT ? "infinity" : value.toISOString();
}

/** Milisegundos de epoca de una columna `timestamptz`, sin depender de la zona de la sesion. */
export const epochMs = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;

/** Arreglos y objetos van como texto JSON: `pg` enviaria un arreglo JS como arreglo de Postgres. */
export const encodeJson = (value: unknown): string | null =>
  value === undefined ? null : JSON.stringify(value);
