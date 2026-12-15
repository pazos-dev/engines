import type { Clock } from "../shared/index.js";
import { MaintenanceError } from "./errors.js";

/**
 * Tamano de lote por defecto y tope de mantenimiento (S15, A14).
 *
 * El host llama a cada barrido por tandas: una corrida borra como maximo el lote configurado y el
 * host la repite o la agenda hasta que el resumen devuelva cero. El tope evita que una sola
 * sentencia retenga locks y bloat sobre tablas grandes.
 */
export const DEFAULT_MAINTENANCE_BATCH_SIZE = 500;
export const MAX_MAINTENANCE_BATCH_SIZE = 1000;

/**
 * Configuracion de un barrido con retencion.
 *
 * `retentionMs` es la antiguedad minima que debe respetarse antes de borrar un registro; el corte
 * se deriva de `clock.now() - retentionMs`. La retencion es responsabilidad del host y debe
 * respetar los requisitos de auditoria y cumplimiento aplicables: el core no inventa ventanas ni
 * acelera borrados por si solo.
 */
export interface MaintenanceConfig {
  readonly retentionMs: number;
  readonly batchSize?: number | undefined;
  readonly clock: Clock;
}

/** Lo que recibe el almacen para borrar una tanda: el corte ya calculado y el tope de filas. */
export interface MaintenanceBatch {
  readonly cutoff: Date;
  readonly limit: number;
}

/** Resumen seguro de un barrido: solo cuantas filas se borraron, nunca su contenido. */
export interface MaintenanceSummary {
  readonly deleted: number;
}

export function resolveMaintenanceConfig(config: MaintenanceConfig): MaintenanceBatch {
  const now = readClock(config.clock);

  if (!Number.isInteger(config.retentionMs) || config.retentionMs <= 0) {
    throw MaintenanceError.invalidRetention();
  }

  const cutoff = new Date(now.getTime() - config.retentionMs);

  if (Number.isNaN(cutoff.getTime())) {
    throw MaintenanceError.invalidRetention();
  }

  return { cutoff, limit: resolveBatchSize(config.batchSize) };
}

function resolveBatchSize(batchSize: number | undefined): number {
  const resolved = batchSize ?? DEFAULT_MAINTENANCE_BATCH_SIZE;

  if (!Number.isInteger(resolved) || resolved < 1 || resolved > MAX_MAINTENANCE_BATCH_SIZE) {
    throw MaintenanceError.invalidBatchSize(MAX_MAINTENANCE_BATCH_SIZE);
  }

  return resolved;
}

function readClock(clock: Clock): Date {
  const now = clock !== undefined && clock !== null ? clock.now() : undefined;

  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw MaintenanceError.invalidClock();
  }

  return now;
}
