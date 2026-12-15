import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Borra una tanda de sesiones terminadas o vencidas (S15, A14).
 *
 * El host agenda y repite el caso de uso: cada llamada borra hasta `batchSize` filas cuyo final o
 * vencimiento es anterior a `now - retentionMs`. La retencion debe respetar los requisitos de
 * auditoria y cumplimiento del host; el resumen solo informa cuantas filas se borraron.
 */
export class PurgeEndedSessions {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const batch = resolveMaintenanceConfig(config);
    const deleted = await store.purgeEndedSessions(batch);

    return { deleted };
  }
}
