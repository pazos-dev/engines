export interface ServiceCursor {
  readonly nameFolded: string;
  readonly id: string;
}

const isCursorPayload = (value: unknown): value is [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string" &&
  typeof value[1] === "string";

/** Se codifica como URI para no depender de Node y conservar cualquier carácter. */
export const encodeServiceCursor = (cursor: ServiceCursor): string =>
  encodeURIComponent(JSON.stringify([cursor.nameFolded, cursor.id]));

/** Devuelve `null` en vez de lanzar: el error de cursor lo decide la aplicación. */
export const decodeServiceCursor = (text: string): ServiceCursor | null => {
  const payload = decodePayload(text);

  if (!isCursorPayload(payload)) {
    return null;
  }

  return { nameFolded: payload[0], id: payload[1] };
};

const decodePayload = (text: string): unknown => {
  try {
    return JSON.parse(decodeURIComponent(text));
  } catch {
    return undefined;
  }
};
