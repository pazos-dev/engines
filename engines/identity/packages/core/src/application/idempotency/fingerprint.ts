/**
 * Representacion canonica del pedido para comparar reintentos.
 *
 * Incluye todos los campos que el caso de uso pone explicitamente y descarta los ausentes, igual que
 * la huella del motor contable: mismo pedido siempre da el mismo texto, y cambiar un campo cambia el
 * `request_hash`. Los objetos anidados se ordenan por clave para que el orden de armado no importe.
 */
function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }

  if (value !== null && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, fieldValue]) => fieldValue !== undefined)
      .map(([field, fieldValue]) => [field, canonicalValue(fieldValue)] as const)
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  }

  return value;
}

export function idempotencyFingerprint(fields: Readonly<Record<string, unknown>>): string {
  const names = Object.keys(fields)
    .filter((name) => fields[name] !== undefined)
    .toSorted();

  return JSON.stringify(names.map((name) => [name, canonicalValue(fields[name])]));
}
