/** Milisegundos de un instante UTC valido, o null si el valor no es una Date utilizable. */
export function instantMs(value: unknown): number | null {
  if (!(value instanceof Date)) return null;
  const time = value.getTime();
  return Number.isFinite(time) ? time : null;
}

/** Dos vigencia semiabiertas [from, to) se solapan solo si sus interiores se cruzan. */
export function intervalsOverlap(
  leftFrom: number,
  leftTo: number | undefined,
  rightFrom: number,
  rightTo: number | undefined,
): boolean {
  const leftEnd = leftTo === undefined ? Number.POSITIVE_INFINITY : leftTo;
  const rightEnd = rightTo === undefined ? Number.POSITIVE_INFINITY : rightTo;
  return leftFrom < rightEnd && rightFrom < leftEnd;
}
