import { createIdentityEngine, PermissionCatalog } from "@pazos-dev/identity-core";

import { CATALOG_DEFINITIONS } from "./catalog.mjs";

export function createBenchEngine(ports) {
  const catalog = new PermissionCatalog(CATALOG_DEFINITIONS);
  const engine = createIdentityEngine({
    ports,
    config: {
      catalog,
      lockoutPolicy: { maxFailedAttempts: 5, baseDelayMs: 60_000, maxDelayMs: 3_600_000 },
      // Tope alto a proposito: el bench siembra sesiones por proposito (validar, refresh, revocar) y
      // no quiere que un login de la misma persona revoque esos objetivos. La politica de sesiones
      // concurrentes se prueba en la suite del motor, no aca.
      sessionPolicy: { maxActiveSessionsPerUser: 1_000_000, onLimit: "revoke-oldest" },
    },
  });

  return { engine, catalog };
}
