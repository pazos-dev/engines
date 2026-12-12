/**
 * El elemento en la posición dada, ya estrechado a `T`.
 *
 * Con `noUncheckedIndexedAccess` un índice devuelve `T | undefined`, y las pruebas
 * que leen `variants[0]` afirman justamente que ese elemento está. Vive acá y no en
 * cada archivo porque es la misma comprobación en todas las suites: si la lista no
 * lo trae, la prueba falla con este error en vez de seguir con `undefined`.
 */
export const elementAt = <T>(items: readonly T[], index: number): T => {
  const item = items[index];

  if (item === undefined) {
    throw new Error(`se esperaba un elemento en la posición ${index}`);
  }

  return item;
};
