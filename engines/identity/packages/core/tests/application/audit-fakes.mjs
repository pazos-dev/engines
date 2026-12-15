/**
 * Doble funcional de `AuditWriter` (D9): guarda las entradas recibidas en orden para poder afirmar
 * que se audito, cuando y adentro de que transaccion. No es un mock: implementa el contrato del
 * puerto y devuelve lo que el caso de uso emitio.
 */
export function createAuditWriter() {
  const entries = [];
  const calls = { record: 0 };

  return {
    entries,
    calls,
    async record(entry) {
      calls.record += 1;
      entries.push(entry);
    },
    of(action, result) {
      return entries.filter(
        (entry) => entry.action === action && (result === undefined || entry.result === result),
      );
    },
    last() {
      return entries.at(-1);
    },
  };
}
