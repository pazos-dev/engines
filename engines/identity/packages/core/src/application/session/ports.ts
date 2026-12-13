import type { Session } from "../../domain/session/index.js";
import type { UserId } from "../../domain/shared/index.js";

/**
 * Las sesiones abiertas, con estado en servidor (D39).
 *
 * `findByTokenHash` busca por el hash que produjo `TokenGenerator`: el token crudo no llega nunca
 * al adaptador, asi que una base filtrada no entrega sesiones usables. La igualdad la resuelve el
 * adaptador con el indice de `session(token_hash)` (L11); recorrer filas para comparar hash por
 * hash ademas de buscar seria trabajo sin resultado. Sin fila responde `null`, que no es un error.
 *
 * `findActiveByUser` es la pregunta de S7 —"la" sesion activa de un usuario— sin SQL adentro:
 * devuelve la sesion no revocada y dentro de sus dos plazos, o `null`. `now` lo aporta el core, que
 * es el unico que lee el reloj (puerto `Clock`), y el adaptador compara contra ese instante y no
 * contra el reloj del motor de la base: dos relojes distintos son dos respuestas distintas.
 *
 * `insert` guarda una sesion recien emitida. Que un usuario tenga una sola sesion viva no lo
 * impone el puerto —el login de T8 revoca la anterior (S7)— pero el adaptador lo respalda con su
 * restriccion, porque dos logins simultaneos no pueden depender del orden de dos escrituras.
 */
export interface SessionRepository {
  findByTokenHash(tokenHash: string): Promise<Session | null>;

  findActiveByUser(userId: UserId, now: Date): Promise<Session | null>;

  insert(session: Session): Promise<void>;
}
