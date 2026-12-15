import type { Company } from "../../domain/company/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { CompanyId, Slug, UserId } from "../../domain/shared/index.js";

/**
 * Resultado del alta de una compania.
 *
 * `slugTaken` no es un error del puerto: el choque contra el unico del slug (D35) es un hecho que el
 * repositorio informa, y el caso de uso lo traduce a su propio error con nombre. Asi quedan cubiertas
 * las dos carreras —la que el caso de uso ve antes de escribir y la que decide la clave unica— sin
 * que el adaptador conozca el vocabulario de los errores.
 */
export type CompanyInsertion =
  { readonly status: "inserted" } | { readonly status: "slugTaken"; readonly company: Company };

/**
 * Lectura y escritura de companias: lo minimo que necesita la tenencia (D3, S2).
 *
 * `findById` responde `null` cuando no hay fila; quien llama decide si eso es un error. Una compania
 * ausente no esta activa, y la capa de aplicacion lo nombra con su propio error.
 *
 * `findBySlug` es la lectura por el segmento de la url. El slug se busca tal como lo produce `Slug`
 * —minusculas, sin acentos— porque la forma ya viene normalizada del dominio. Es una consulta previa
 * para no escribir de gusto, **no** la garantia: la unicidad la sostiene la base (D35) y por eso el
 * alta sabe responder `slugTaken`.
 *
 * `insert` es un alta y no un upsert: reemplazar a la compania que ya tiene ese slug convertiria un
 * choque de identidad en un cambio silencioso de dueno.
 *
 * `update` reemplaza una compania **ya guardada** con el mismo `id`, que es la escritura de las
 * transiciones que devuelve el agregado (D30). Un id que no esta no se crea: cambiar el estado de una
 * compania que no existe es un hecho que nunca ocurrio. El adaptador lo resuelve con un
 * `UPDATE ... WHERE id = $1` y lo reporta como error de invariante si no toco ninguna fila.
 */
export interface CompanyRepository {
  findById(companyId: CompanyId): Promise<Company | null>;

  findBySlug(slug: Slug): Promise<Company | null>;

  insert(company: Company): Promise<CompanyInsertion>;

  update(company: Company): Promise<void>;
}

/**
 * Las membresias de una compania: el vinculo N:M de S2, leido por compania.
 *
 * `findByCompanyAndUser` es la pregunta de una sesion que cambia de compania activa: el usuario ya
 * esta identificado por su token y lo que falta saber es que rol tiene **en esa** compania. Sin fila
 * responde `null`, que no es un error. El adaptador la resuelve con el unico
 * `membership(company_id, user_id)` de D35.
 *
 * `listByCompany` es la lectura completa de una compania, que es lo que necesitan `CompanyMemberships`
 * (los invariantes del owner, S18/D22) y el conteo de cupo: las dos cosas se resuelven **adentro** de
 * la unidad de trabajo bloqueada por compania (D16, D24), nunca antes.
 *
 * `insert` guarda una membresia nueva. Que un usuario tenga una sola membresia por compania lo impone
 * el unico de D35; el caso de uso pregunta antes para no escribir de gusto.
 *
 * `update` reemplaza una membresia **ya guardada** con el mismo `id`: suspender, reactivar, dar de baja
 * y cambiar roles devuelven una membresia nueva y la fila es la misma.
 */
export type MembershipInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "alreadyExists"; readonly membership: Membership };

export interface MembershipRepository {
  listByCompany(companyId: CompanyId): Promise<readonly Membership[]>;

  findByCompanyAndUser(companyId: CompanyId, userId: UserId): Promise<Membership | null>;

  insert(membership: Membership): Promise<MembershipInsertion>;

  update(membership: Membership): Promise<void>;
}

/**
 * La unidad de trabajo por compania (D16, D24), sin SQL adentro.
 *
 * El bloqueo no se puede expresar con los repositorios: "cuenta el cupo y despues escribe" es una
 * transaccion, no dos llamadas, y una transaccion sola **no serializa** (D16). Lo que serializa es el
 * adaptador tomando `SELECT id FROM company WHERE id = $1 FOR UPDATE` sobre la fila de la compania
 * antes de correr el trabajo. Este puerto dice eso sin nombrar una sola sentencia.
 *
 * Dos entradas, porque son dos situaciones distintas y ninguna se puede confundir con la otra:
 *
 * - `run` es atomicidad y nada mas. Es lo que necesita el alta (D22: la compania y su primer owner son
 *   una sola transaccion) cuando la fila todavia no existe y no hay nada que bloquear.
 * - `runLocked` es atomicidad **mas** el bloqueo de la compania, y es obligatorio para toda mutacion
 *   que cambie el cupo o el ownership. El adaptador bloquea antes de la primera lectura, asi que lo
 *   que el trabajo lea ya nadie lo puede mover: `maxUsers` de `SeatLimitReader` y el conteo de
 *   membresias se leen adentro, despues del bloqueo (D16, D24).
 *
 * **El core nunca cuenta cupo fuera de `runLocked`.** No es una convencion de estilo: contar afuera
 * deja que dos altas simultaneas lean el mismo numero y entren las dos, que es exactamente el bug que
 * D16 existe para evitar. El mismo bloqueo serializa los cambios de ownership (D24).
 */
export interface CompanyUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;

  runLocked<T>(companyId: CompanyId, work: () => Promise<T>): Promise<T>;
}

/**
 * El cupo de usuarios de una compania, que es lo unico que el motor sabe del plan (D18).
 *
 * El plan vive en el host: `Plan { planKey, maxUsers, features, limits }` y `CompanyPlan` son suyos.
 * Al motor cruza un numero y nada mas —ni el estado de la suscripcion, ni los modulos contratados, ni
 * el proveedor de pagos (S3, S4, D5)—. Una compania sin plan vigente responde el numero que el host
 * decida, cero incluido; el motor no interpreta la ausencia.
 *
 * Se lee **una vez por mutacion y adentro de `runLocked`** (D16, L11), porque el numero que vale es el
 * que estaba vigente cuando se tomo el bloqueo. Leerlo antes deja la puerta abierta a que el plan se
 * reduzca entre la lectura y la escritura.
 *
 * Esta mitad de T10 solo declara el puerto: las mutaciones que lo consultan (invitar, aceptar,
 * suspender, dar de baja, reactivar) son de la segunda mitad y de T12.
 */
export interface SeatLimitReader {
  maxUsers(companyId: CompanyId): Promise<number>;
}
