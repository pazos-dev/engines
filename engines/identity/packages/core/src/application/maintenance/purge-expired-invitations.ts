import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Borra una tanda de invitaciones terminales o vencidas (S15, A14).
 *
 * Cada llamada borra hasta `batchSize` filas cuya terminacion o vencimiento es anterior al corte y
 * nunca toca una invitacion pendiente todavia vigente. El host agenda y repite el barrido, y
 * configura la retencion conforme a auditoria y cumplimiento.
 */
export class PurgeExpiredInvitations {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const batch = resolveMaintenanceConfig(config);
    const deleted = await store.purgeExpiredInvitations(batch);

    return { deleted };
  }
}
