import assert from "node:assert/strict";

/**
 * Las aserciones que comparten las pruebas de eventos (T13, D36), aparte del archivo de pruebas por
 * el mismo motivo que `company-fakes.mjs`: no es otra tecnica, es el mismo control escrito una vez.
 *
 * Los dos controles que D36/D37 exigen sobre un evento son distintos y por eso estan separados:
 *
 * - **Forma**: un evento no puede tener un campo llamado `token`, `tokenHash`, `password` ni
 *   `passwordHash`. Eso se mira sobre los **nombres** de las claves, a cualquier profundidad.
 * - **Contenido**: el secreto concreto que la prueba uso como centinela no puede aparecer en el
 *   evento serializado. Eso se mira sobre los **valores**.
 *
 * Un evento que pase uno y no el otro sigue siendo una fuga: el primero ataja el campo de mas, el
 * segundo ataja el secreto escondido en un campo que parece inocente.
 */

/** Los nombres de campo que un evento de identidad no puede llevar nunca (D36, D37). */
export const FORBIDDEN_FIELD_NAMES = ["token", "tokenHash", "password", "passwordHash"];

/** Todos los nombres de clave del objeto, a cualquier profundidad. */
export function fieldNames(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) {
      fieldNames(item, found);
    }

    return found;
  }

  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      found.add(key);
      fieldNames(nested, found);
    }
  }

  return found;
}

/**
 * Un evento y una lista de eventos son datos congelados (D36): el host no puede agregarles un campo
 * ni vaciar la lista despues de recibirla.
 */
export function assertFrozenEvents(events) {
  assert.ok(Array.isArray(events), "events must be an array");
  assert.ok(Object.isFrozen(events), "the events list must be frozen");

  for (const event of events) {
    assert.ok(Object.isFrozen(event), `event ${event.type} must be frozen`);

    for (const value of Object.values(event)) {
      if (Array.isArray(value)) {
        assert.ok(Object.isFrozen(value), `the list carried by ${event.type} must be frozen`);
      }
    }
  }
}

/** Ni un campo prohibido por nombre, ni un centinela por contenido. */
export function assertCarriesNoSecret(events, secrets = []) {
  assertFrozenEvents(events);

  for (const event of events) {
    assertNoForbiddenFields(event);

    const serialized = JSON.stringify(event);

    for (const secret of secrets) {
      assert.ok(
        !serialized.includes(secret),
        `event ${event.type} leaks a known secret: ${serialized}`,
      );
    }
  }
}

/** Lo mismo que la forma de un evento, para cualquier dato que el host vaya a escribir (D37). */
export function assertNoForbiddenFields(value) {
  const forbidden = [...fieldNames(value)].filter((name) => FORBIDDEN_FIELD_NAMES.includes(name));

  assert.deepEqual(forbidden, [], `carries a forbidden field name: ${forbidden.join(", ")}`);
}

/** Los tipos que trae la lista, en orden: es lo que afirma "el caso de uso devuelve este evento". */
export function eventTypes(events) {
  return events.map((event) => event.type);
}

/** El unico evento de la lista, exigiendo que sea el unico: dos eventos donde se espera uno es un error. */
export function onlyEvent(events) {
  assert.equal(events.length, 1, `expected exactly one event, got ${eventTypes(events)}`);

  return events[0];
}
