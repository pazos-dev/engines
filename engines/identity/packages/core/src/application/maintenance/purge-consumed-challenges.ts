import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Borra una tanda de desafios consumidos o vencidos (S15, A14).
 *
 * Cada llamada borra hasta `batchSize` desafios cuyo consumo o vencimiento es anterior al corte.
 * El host agenda y repite el barrido y elige una retencion compatible con auditoria y cumplimiento.
 */
export class PurgeConsumedChallenges {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const batch = resolveMaintenanceConfig(config);
    const deleted = await store.purgeConsumedChallenges(batch);

    return { deleted };
  }
}
