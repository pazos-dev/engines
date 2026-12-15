import type { MaintenanceBatch } from "./config.js";

/**
 * Puerto estrecho de los barridos de mantenimiento (S15, A14).
 *
 * Cada metodo borra como maximo el lote pedido y devuelve cuantas filas borro, sin devolver filas
 * ni contenido: el caso de uso solo necesita el conteo. La retencion y el corte los decide el core
 * con el reloj del host; el adaptador solo ejecuta el borrado acotado. El host agenda y repite
 * estas llamadas, y define ventanas de retencion conformes con auditoria y cumplimiento.
 */
export interface MaintenanceStore {
  purgeEndedSessions(batch: MaintenanceBatch): Promise<number>;

  purgeExpiredInvitations(batch: MaintenanceBatch): Promise<number>;

  purgeConsumedChallenges(batch: MaintenanceBatch): Promise<number>;

  purgeExpiredIdempotencyKeys(batch: MaintenanceBatch): Promise<number>;

  pruneSecurityAudit(batch: MaintenanceBatch): Promise<number>;

  purgeDeletedAccountSecrets(limit: number): Promise<number>;
}
