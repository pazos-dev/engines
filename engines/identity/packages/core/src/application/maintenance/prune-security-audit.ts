import { resolveMaintenanceConfig } from "./config.js";
import type { MaintenanceConfig, MaintenanceSummary } from "./config.js";
import type { MaintenanceStore } from "./ports.js";

/**
 * Poda una tanda de auditoria de seguridad antigua (S15, A14).
 *
 * Solo corre con una retencion positiva y valida; el corte `now - retentionMs` decide que entradas
 * son anteriores. El host agenda y repite la poda, y la ventana debe respetar los requisitos de
 * auditoria y cumplimiento aplicables. El resumen solo expone el conteo borrado.
 */
export class PruneSecurityAudit {
  private constructor() {}

  static async execute(
    store: MaintenanceStore,
    config: MaintenanceConfig,
  ): Promise<MaintenanceSummary> {
    const batch = resolveMaintenanceConfig(config);
    const deleted = await store.pruneSecurityAudit(batch);

    return { deleted };
  }
}
