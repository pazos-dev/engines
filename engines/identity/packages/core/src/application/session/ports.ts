import type { Session } from "../../domain/session/index.js";
import type { CompanyId, SessionId, UserId } from "../../domain/shared/index.js";
import type { SessionPageRequest } from "./listing.js";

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
 * `listActiveByUser` es la misma pregunta en plural: las sesiones vivas del usuario en `now`. Existe
 * porque revocar todas (D33), listar las abiertas y elegir la mas antigua cuando la politica lo pide
 * necesitan la lista, no la primera. Con `page` devuelve una pagina acotada en orden determinista
 * —`issuedAt` descendente y `id` descendente— con el tope de `MAX_SESSION_PAGE_LIMIT`; la pagina
 * ausente conserva la lectura interna completa que usan login y revocacion masiva, y el listado
 * publico (`ListSessions`) siempre pasa una pagina con `DEFAULT_SESSION_PAGE_LIMIT` por defecto.
 * `countLiveByUser` es el conteo estrecho que decide el tope sin hidratar filas (S22, A16).
 *
 * `closeExpiredByUser` **cierra** la sesion que vencio sin ser revocada. **Cerrar no es revocar**, y el
 * adaptador tiene que distinguirlo en la fila (L33): el instante que queda escrito es cuando de verdad
 * termino —el primero de sus dos plazos, nunca `now`— y no es una decision de nadie, se termino. Por eso
 * `Session.revoke` sigue negandose a revocar una vencida y por eso `revoked_at` no puede llevar las dos
 * cosas: una fila que dice "revocada" cuando nadie la revoco es una fila que miente sobre quien la
 * termino. El indice parcial de la base mira las dos terminaciones.
 *
 * El barrido deja la fila vencida fuera de las vivas y la cierra anotando cuando murio. El metodo
 * devuelve cuantas cerro, cero incluido. Es idempotente: la segunda pasada no encuentra nada. El login
 * lo llama en cada alta, sin preguntar antes: preguntar seria una lectura de mas y una carrera entre la
 * lectura y la escritura.
 *
 * `insert` guarda una sesion recien emitida, con su etiqueta opcional de dispositivo. El tope de
 * sesiones vivas lo aplica el login bajo el lock del usuario (S22, A16), y el adaptador respalda la
 * convivencia con un indice parcial no unico.
 *
 * Las dos escrituras de una sesion ya guardada son **estrechas**, una por operacion, y por eso el
 * puerto no tiene un `update` (S3).
 *
 * `revoke` cierra una sesion viva por su id y anota cuando: recibe el id y el instante, nunca la
 * fila. Existe porque el puerto viejo recibia la sesion entera y reescribia —con la copia que el
 * llamador tuviera en la mano— el `company_id`, el `token_hash`, los dos plazos y el `revoked_at`:
 * una copia leida antes de una revocacion des-revocaba la sesion al guardarse, que es el bug de la
 * resurreccion. Ahora la unica columna que se mueve es `revoked_at`, y el resto de la fila no tiene
 * por donde cambiar. Responde si la sesion **seguia viva**: una ya revocada, una vencida y una que
 * gasto su tope absoluto responden `false` y no escriben nada, porque anotar una revocacion sobre
 * algo que ya no estaba abierto seria escribir un hecho que no ocurrio. `Logout` usa este `revoke`
 * con el id que resolvio el token en el preview: un `Refresh` concurrente puede haber rotado el
 * `token_hash` de la misma fila sin cambiar el id que hay que cerrar.
 *
 * `rotate` cambia el secreto de una sesion viva y abre su ventana: recibe **el hash del token
 * esperado** y la copia rotada. La espera no es un detalle, es la mitad del contrato: el adaptador
 * escribe solo si la fila sigue viva **y** su `token_hash` sigue siendo el esperado, asi que dos
 * refresh del mismo token no pueden ganar los dos y el que llega tarde no puede guardar un token
 * que el portador no tiene. Lo que se escribe es el hash nuevo, la emision y la ventana; el
 * `company_id`, el `user_id` y el tope absoluto de la cadena salen de la fila guardada, nunca de la
 * copia. Responde `false` —sin escribir— si la fila no esta, si ya no esta viva o si el token
 * esperado ya no es el suyo.
 *
 * `moveCompany` cambia solo la compania activa de una sesion viva. Recibe el id, el hash esperado y
 * la compania nueva: los dos primeros guardan la carrera y el tercero es la unica columna que puede
 * moverse. Devuelve `false` sin escribir si la fila ya no esta viva o el hash cambio.
 *
 * `revokeByCompanyAndUser` y `revokeByCompany` son las revocaciones masivas que acompanan al ciclo de
 * vida (T3, S3): suspender o dar de baja una membresia tumba las sesiones de esa persona en esa
 * compania, y suspender o archivar una compania tumba todas las suyas. Reciben el instante del core y
 * devuelven solo las sesiones que de verdad se revocaron —vivas en ese instante y de ese alcance—,
 * para que el caso de uso pueda armar los eventos sin una lectura previa que abra otra carrera. Son
 * escrituras estrechas: mueven `revoked_at` y nada mas.
 */
export interface SessionRepository {
  findByTokenHash(tokenHash: string): Promise<Session | null>;

  findActiveByUser(userId: UserId, now: Date): Promise<Session | null>;

  listActiveByUser(
    userId: UserId,
    now: Date,
    page?: SessionPageRequest,
  ): Promise<readonly Session[]>;

  /**
   * Las sesiones del usuario que siguen revocables en `now`: no revocadas, no cerradas y dentro de
   * sus plazos. A diferencia de las lecturas vivas no exige `issued_at <= now`: una sesion emitida
   * por delante del reloj (rotacion concurrente o desfasaje de relojes) tiene que poder revocarse.
   */
  listRevocableByUser(userId: UserId, now: Date): Promise<readonly Session[]>;

  /** Cuenta las sesiones vivas del usuario en `now` sin hidratar entidades (S22, A16). */
  countLiveByUser(userId: UserId, now: Date): Promise<number>;

  /**
   * Cierra las sesiones del usuario que ya terminaron por tiempo y no fueron revocadas, y devuelve
   * cuantas cerro. Cerrar no es revocar: se anota el instante en que de verdad terminaron, que es el
   * primero de los dos plazos, no el `now` de la llamada.
   */
  closeExpiredByUser(userId: UserId, now: Date): Promise<number>;

  insert(session: Session): Promise<void>;

  revoke(sessionId: SessionId, now: Date): Promise<boolean>;

  revokeByCompanyAndUser(
    companyId: CompanyId,
    userId: UserId,
    now: Date,
  ): Promise<readonly Session[]>;

  revokeByCompany(companyId: CompanyId, now: Date): Promise<readonly Session[]>;

  moveCompany(
    sessionId: SessionId,
    previousTokenHash: string,
    companyId: CompanyId,
    now: Date,
  ): Promise<boolean>;

  rotate(previousTokenHash: string, rotated: Session): Promise<boolean>;
}
