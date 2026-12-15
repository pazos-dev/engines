import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de mantenimiento (S15, A14).
 *
 * La configuracion del barrido viene del host y se valida antes de tocar el almacen: una retencion
 * no positiva o un lote sin rango borrarian mas de lo que el host pidio o dejarian la tabla sin
 * mantenimiento. Ningun mensaje lleva datos de filas: los resumenes solo exponen conteos.
 */
export class MaintenanceError extends ApplicationError {
  static invalidRetention(): MaintenanceError {
    return new MaintenanceError(
      "the maintenance retention window must be a positive integer in milliseconds",
      "InvalidMaintenanceRetentionError",
    );
  }

  static invalidBatchSize(max: number): MaintenanceError {
    return new MaintenanceError(
      `the maintenance batch size must be an integer between 1 and ${max}`,
      "InvalidMaintenanceBatchSizeError",
    );
  }

  static invalidClock(): MaintenanceError {
    return new MaintenanceError(
      "the maintenance clock returned an invalid instant",
      "InvalidMaintenanceClockError",
    );
  }
}
