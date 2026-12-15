import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Borra una tanda de claves de idempotencia expiradas (S15, A14).
 *
 * La clave se considera vieja cuando su `expires_at` quedo antes de `now - retentionMs`; cada
 * llamada respeta `batchSize`. El host agenda y repite el barrido y fija la retencion segun sus
 * requisitos de auditoria y cumplimiento.
 */
export class PurgeExpiredIdempotencyKeys {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const batch = resolveMaintenanceConfig(config);
    const deleted = await store.purgeExpiredIdempotencyKeys(batch);

    return { deleted };
  }
}
