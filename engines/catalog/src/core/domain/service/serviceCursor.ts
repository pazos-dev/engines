/**
 * La posición de una página de servicios, tal como viaja dentro de un cursor.
 *
 * El orden de la búsqueda es `(nameFolded, id)`, así que la posición lleva los dos
 * campos de la última fila entregada.
 */
export interface ServiceCursor {
  /** El nombre plegado de la última fila entregada. */
  readonly nameFolded: string;
  readonly id: string;
}

/** El cursor es un arreglo de dos: nombre plegado e id. */
const isCursorPayload = (value: unknown): value is [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string" &&
  typeof value[1] === "string";

/**
 * El string opaco que el motor emite y el llamador sólo devuelve.
 *
 * No es una API del llamador ni un identificador adivinable: es la posición que el
 * motor arma desde su propia fila, y quien la recibe la devuelve tal cual. Se
 * codifica como URI y no en base64 para no depender de un módulo de Node y para que
 * un nombre con cualquier carácter sobreviva al viaje.
 */
export const encodeServiceCursor = (cursor: ServiceCursor): string =>
  encodeURIComponent(JSON.stringify([cursor.nameFolded, cursor.id]));

/**
 * La posición que el cursor lleva adentro, o `null` si no se decodifica.
 *
 * Devuelve `null` en lugar de lanzar: quién rechaza y con qué error es una decisión
 * de la aplicación —`InvalidCursorError`—, no del formato.
 */
export const decodeServiceCursor = (text: string): ServiceCursor | null => {
  const payload = decodePayload(text);

  if (!isCursorPayload(payload)) {
    return null;
  }

  return { nameFolded: payload[0], id: payload[1] };
};

/** El JSON que el cursor envuelve, o `undefined` si el string no es un cursor. */
const decodePayload = (text: string): unknown => {
  try {
    return JSON.parse(decodeURIComponent(text));
  } catch {
    return undefined;
  }
};
