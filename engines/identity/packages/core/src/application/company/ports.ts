import type { Company } from "../../domain/company/index.js";
import type { Membership } from "../../domain/membership/index.js";
import type { Role } from "../../domain/role/index.js";
import type { CompanySettings } from "../../domain/settings/index.js";
import type { CompanyId, MembershipId, RoleId, Slug, UserId } from "../../domain/shared/index.js";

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

  /** La configuracion guardada, ya migrada a la version vigente, o `null` si la columna esta nula. */
  findSettings(companyId: CompanyId): Promise<CompanySettings | null>;

  insert(company: Company): Promise<CompanyInsertion>;

  update(company: Company): Promise<void>;

  /** Escribe solo el nombre: el slug, el estado y las settings quedan como estaban (D15, S8). */
  updateName(companyId: CompanyId, name: string): Promise<void>;

  /** Persiste el jsonb validado por el value object; la base aplica sus restricciones de dominio. */
  updateSettings(companyId: CompanyId, settings: CompanySettings): Promise<void>;
}

/**
 * Las membresias de una compania: el vinculo N:M de S2, leido por compania.
 *
 * `findByCompanyAndUser` es la pregunta de una sesion que cambia de compania activa: el usuario ya
 * esta identificado por su token y lo que falta saber es que rol tiene **en esa** compania. Sin fila
 * responde `null`, que no es un error. El adaptador la resuelve con el unico
 * `membership(company_id, user_id)` de D35.
 *
 * `listByUser` lee todas las membresias de una persona en todas sus companias, con sus roles. Es lo
 * que necesita el ciclo de vida de usuario (T3): suspenderlo o eliminarlo no puede dejar ninguna
 * compania sin owner activo, y para saberlo hay que mirar cada vinculo, no solo una compania.
 *
 * `listByCompany` es la lectura completa de una compania, que es lo que necesitan `CompanyMemberships`
 * (los invariantes del owner, S18/D22). El conteo de cupo ya no pasa por aca: usa los puertos de
 * lectura especializados (`SeatUsageQueries` y `MembershipExistenceReader`) para no hidratar entidades
 * completas solo para contar o preguntar si existen (S10/A9). Las dos lecturas se resuelven **adentro**
 * de la unidad de trabajo bloqueada por compania (D16, D24), nunca antes.
 *
 * `findById` es la lectura de las operaciones sobre una membresia concreta —asignarle o quitarle un rol—
 * cuando quien llama ya tiene la membresia y no la fila del usuario. Pide la compania porque los ids no
 * son globales: la membresia de otro inquilino con el mismo id no existe (D35, L15).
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

  listByUser(userId: UserId): Promise<readonly Membership[]>;

  /**
   * Usuarios no activos con membresia en la compania (T23). El adaptador lo resuelve con un join a
   * `"user"`; un fake que no lo implemente se comporta como si no hubiera usuarios inactivos.
   */
  inactiveUserIdsByCompany?(companyId: CompanyId): Promise<readonly UserId[]>;

  findByCompanyAndUser(companyId: CompanyId, userId: UserId): Promise<Membership | null>;

  findById(companyId: CompanyId, membershipId: MembershipId): Promise<Membership | null>;

  insert(membership: Membership): Promise<MembershipInsertion>;

  update(membership: Membership): Promise<void>;
}

/**
 * La unidad de trabajo por compania (D16, D24), sin SQL adentro.
 *
 * El bloqueo no se puede expresar con los repositorios: "cuenta el cupo y despues escribe" es una
 * transaccion, no dos llamadas, y una transaccion sola **no serializa** (D16). Lo que serializa es el
 * adaptador tomando `SELECT id FROM company WHERE id = $1 FOR NO KEY UPDATE` sobre la fila de la
 * compania antes de correr el trabajo. La fuerza es `FOR NO KEY UPDATE` y no `FOR UPDATE` (T22): sigue
 * serializando escritores contra escritores, pero es compatible con el `FOR KEY SHARE` que PostgreSQL
 * toma sobre la fila referenciada por las FK de auditoria, y evita el deadlock 40P01 entre el lock de
 * usuario y el de compania. Este puerto dice eso sin nombrar una sola sentencia.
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
 *
 * **Orden de bloqueos (A13)**: cuando una operacion necesite la compania y ademas una fila de usuario
 * o de sesion/credencial, toma primero la fila de `company` y despues la otra; nunca al reves, para que
 * dos flujos concurrentes no se esperen en circulo. Los cambios de plan del host tambien son parte de
 * la coordinacion: si mueven `maxUsers`, tienen que leer y escribir el limite bajo el mismo bloqueo de
 * la fila de `company` (`runLocked(companyId, ...)` o un `SELECT ... FOR NO KEY UPDATE` equivalente
 * en su transaccion). Cambiar el plan por fuera de ese lock deja una ventana en la que una operacion
 * que consume cupo lee un limite viejo y sobreasigna asientos.
 */
export interface CompanyUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;

  runLocked<T>(companyId: CompanyId, work: () => Promise<T>): Promise<T>;

  /**
   * Atomicidad con la fila del usuario tomada (T23): la usa `CreateCompany`, donde todavia no hay
   * compania que bloquear y el owner tiene que validarse contra una suspension concurrente.
   */
  runWithLockedUser?<T>(userId: UserId, work: () => Promise<T>): Promise<T>;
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
 * Lo consultan el alta de un miembro y la emision de una invitacion, que son las mutaciones que
 * consumen cupo. Las mutaciones de ownership no lo leen: quitar, suspender o transferir no cambia el
 * total de asientos ocupados. El cambio de plan es del host y debe leer/escribir este numero bajo el
 * mismo bloqueo de la fila de `company` que toman esas mutaciones (ver `CompanyUnitOfWork`).
 */
export interface SeatLimitReader {
  maxUsers(companyId: CompanyId): Promise<number>;
}

/**
 * Los asientos ocupados por membresias de una compania, contados (S10/A9).
 *
 * Es un puerto de lectura especializado compatible con CQRS: pide un numero y nada mas, para que el
 * adaptador lo resuelva con `COUNT(*) ... WHERE company_id = $1 AND status IN ('active', 'suspended')`
 * sobre `membership_company_status_idx` sin hidratar entidades ni sus roles. Las suspendidas ocupan
 * cupo (D26); las dadas de baja no.
 *
 * Se consulta adentro de `runLocked` y despues de leer `SeatLimitReader.maxUsers` (D16, D24): contar
 * antes del bloqueo deja que dos altas simultaneas lean el mismo numero.
 */
export interface SeatUsageQueries {
  countOccupied(companyId: CompanyId): Promise<number>;
}

/**
 * La existencia de una membresia por compania y usuario, sin hidratar la fila (S10/A9).
 *
 * El unico `membership(company_id, user_id)` de D35 contesta la pregunta en una lectura de indice,
 * incluyendo cualquier estado —una baja conserva su fila (D41)—. El alta de un miembro y la aceptacion
 * de una invitacion solo necesitan saber si ya existe para rechazarla; no necesitan roles ni estado, y
 * traer la entidad completa para tirarla seria la hidratacion que S10 elimina.
 */
export interface MembershipExistenceReader {
  existsByCompanyAndUser(companyId: CompanyId, userId: UserId): Promise<boolean>;
}

/**
 * Las invitaciones pendientes de una compania, contadas (S15, D19).
 *
 * Una invitacion emitida reserva un lugar desde el momento en que se emite, asi que el cupo efectivo
 * es membresias activas + suspendidas + invitaciones pendientes. Contarlas exige leer un agregado que
 * no es de esta carpeta, y el caso de uso no tiene por que conocer sus estados ni su forma: pregunta
 * por un numero y nada mas.
 *
 * Es un conteo y no una lista de invitaciones a proposito (L11): el adaptador lo resuelve con un
 * `COUNT` sobre las pendientes y vigentes en `now`, no trayendo filas para contarlas.
 *
 * Como `SeatLimitReader`, se consulta adentro de `runLocked` y despues del bloqueo (D16, D24): contar
 * antes deja que dos altas simultaneas lean el mismo numero.
 */
export interface PendingInvitationReader {
  countPendingByCompany(companyId: CompanyId, now: Date): Promise<number>;
}

/**
 * La lectura minima de roles para validar las escrituras que reciben role ids (S17, D35).
 *
 * `findByIds` recibe la compania y devuelve solo los roles que existen en esa compania. Una escritura
 * de membresia o de invitacion usa este puerto para rechazar ids ajenos antes de persistir; la
 * compania entra siempre para que el mismo id de otro inquilino no sea alcanzable (L15). El
 * `RoleRepository` de la capa de autorizacion satisface esta forma sin adaptador extra.
 */
export interface CompanyRoleReader {
  findByIds(companyId: CompanyId, roleIds: readonly RoleId[]): Promise<readonly Role[]>;
}

/**
 * El rol `owner` de cada compania, resuelto por el host (D23, A4).
 *
 * El motor no reconoce roles por nombre: el id del rol owner lo elige la plantilla al crear la
 * compania y el host lo conserva. Los casos de uso que no tienen una compania en la entrada —el
 * ciclo de vida de usuario a nivel plataforma— lo piden por este puerto para aplicar el invariante
 * del ultimo owner activo en cada una de las companias del usuario.
 */
export interface CompanyOwnerRoleReader {
  ownerRoleId(companyId: CompanyId): Promise<RoleId>;
}
