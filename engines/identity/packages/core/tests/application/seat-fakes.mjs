/**
 * Dobles funcionales del cupo (D18, D19, D26).
 *
 * Viven aparte de `company-fakes.mjs` por el mismo motivo que ese archivo vive aparte de
 * `fakes.mjs`: el tope de lineas que mira el linter. Son los mismos dobles, no otra tecnica.
 *
 * Los dos escriben en el `journal` compartido con la unidad de trabajo porque lo unico que el core
 * puede afirmar de estos puertos es **cuando** se los llamo: el cupo se lee una vez por mutacion y
 * despues del bloqueo (D16, L11), y eso se ve en el orden del journal, no en el resultado.
 */

/**
 * El cupo de usuarios que el host resuelve para la compania (D18).
 *
 * Acepta un numero o una funcion `(companyId) => number`, para que una prueba pueda darle a cada
 * compania su propio limite sin inventar un segundo doble.
 */
export function createSeatLimitReader(maxUsers = 0, { journal } = {}) {
  const calls = { maxUsers: 0 };

  return {
    calls,
    async maxUsers(companyId) {
      calls.maxUsers += 1;
      journal?.push("seat-limit.maxUsers");

      return typeof maxUsers === "function" ? maxUsers(companyId) : maxUsers;
    },
  };
}

/**
 * Los asientos ocupados por membresias, contados en la base (S10/A9).
 *
 * Acepta un numero o una funcion `(companyId) => number` para que una prueba pueda contar sobre el
 * mismo repositorio de membresias que usa el caso de uso y no inventar un numero paralelo.
 */
export function createSeatUsageQueries(countOccupied = 0, { journal } = {}) {
  const calls = { countOccupied: 0 };

  return {
    calls,
    async countOccupied(companyId) {
      calls.countOccupied += 1;
      journal?.push("seat-usage.countOccupied");

      return typeof countOccupied === "function" ? countOccupied(companyId) : countOccupied;
    },
  };
}

/**
 * Las invitaciones pendientes de una compania, contadas (S15, D19).
 *
 * El caso de uso no entra al agregado `Invitation` para contar: pregunta por este puerto angosto, y
 * lo mismo va a hacer T12 al invitar. Que aca sea un numero y no una lista es la forma de que el
 * adaptador lo resuelva con un `COUNT` y no trayendo filas para contarlas (L11).
 */
export function createPendingInvitationReader(pending = 0, { journal } = {}) {
  const calls = { countPendingByCompany: 0, now: [] };

  return {
    calls,
    async countPendingByCompany(companyId, now) {
      calls.countPendingByCompany += 1;
      calls.now.push(new Date(now));
      journal?.push("invitation.countPendingByCompany");

      return typeof pending === "function" ? pending(companyId, now) : pending;
    },
  };
}
