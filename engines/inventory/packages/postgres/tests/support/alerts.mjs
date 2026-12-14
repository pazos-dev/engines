/**
 * Sink de avisos para las pruebas.
 *
 * El registro lo pide como puerto requerido, asi que cada caso que arma las dependencias tiene que
 * aportar uno. El que no examina los avisos usa el silencioso; el que si, el que guarda lo empujado
 * para compararlo despues del commit.
 */
export function silentAlerts() {
  return { emit: async () => {} };
}

/** Guarda cada emision como llego: una sola llamada por registro, con la lista completa. */
export function recordingAlerts() {
  const emitted = [];

  return {
    emit: async (alerts) => {
      emitted.push(alerts);
    },
    emitted: () => emitted,
    flat: () => emitted.flat(),
    calls: () => emitted.length,
  };
}
