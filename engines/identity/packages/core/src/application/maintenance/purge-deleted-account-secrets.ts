import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Purga los secretos de cuentas dadas de baja (S15, A14, D41).
 *
 * Credenciales, desafios y sesiones de usuarios con estado `deleted` se borran en tandas de
 * `batchSize`; la fila anonimizada del usuario y su historial de membresias quedan intactos. La
 * configuracion valida la misma forma que los demas barridos, incluida la retencion, pero la purga
 * no espera la ventana: son secretos activos de una cuenta que ya no existe. El host agenda y
 * repite el barrido hasta que el conteo llegue a cero.
 */
export class PurgeDeletedAccountSecrets {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const { limit } = resolveMaintenanceConfig(config);
    const deleted = await store.purgeDeletedAccountSecrets(limit);

    return { deleted };
  }
}
