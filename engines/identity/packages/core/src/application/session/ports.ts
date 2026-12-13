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
 * `listActiveByUser` es la misma pregunta en plural: **todas** las sesiones vivas del usuario en
 * `now`, sin orden prometido. Existe porque revocar todas (D33) y listar las abiertas necesitan la
 * lista, no la primera. Hoy S7 hace que sea de cero o una, pero el caso de uso no puede depender de
 * que el invariante se cumpla en la base para no dejar sesiones vivas de una cuenta comprometida.
 *
 * `insert` guarda una sesion recien emitida. Que un usuario tenga una sola sesion viva no lo impone
 * el puerto —el login de T8 revoca la anterior (S7)— pero el adaptador lo respalda con su
 * restriccion, porque dos logins simultaneos no pueden depender del orden de dos escrituras.
 *
 * `update` reemplaza una sesion **ya guardada** con el mismo `id`: rotar cambia el hash del token y
 * la ventana, revocar escribe `revokedAt`, y en los dos casos la fila es la misma. No es un alta: un
 * id que no esta no se crea, porque rotar o revocar una sesion que no existe es un hecho que nunca
 * ocurrio. El adaptador lo resuelve con un `UPDATE ... WHERE id = $1` y lo reporta como error de
 * invariante si no toco ninguna fila.
 */
export interface SessionRepository {
  findByTokenHash(tokenHash: string): Promise<Session | null>;

  findActiveByUser(userId: UserId, now: Date): Promise<Session | null>;

  listActiveByUser(userId: UserId, now: Date): Promise<readonly Session[]>;

  insert(session: Session): Promise<void>;

  update(session: Session): Promise<void>;
}
