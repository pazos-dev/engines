import type { Membership } from "../../domain/membership/index.js";
import type { Role } from "../../domain/role/index.js";
import type { CompanyId, PermissionKey, RoleId, UserId } from "../../domain/shared/index.js";
import type { PermissionSyncPlan, StoredPermissionRow } from "./sync-plan.js";

/**
 * Los roles de una membresia, leidos por compania (D27, D35).
 *
 * Es lo unico que la resolucion de permisos necesita de un repositorio de roles, y por eso es un puerto
 * aparte: los casos de uso que entregan roles —el alta de un miembro, una invitacion— ya tienen su
 * propia lectura minima (`CompanyRoleReader`), y resolver los permisos del actor no deberia obligarlos a
 * cargar un `RoleRepository` entero. `RoleRepository` lo satisface sin adaptador extra.
 */
export interface RolePermissionReader {
  findByIds(companyId: CompanyId, roleIds: readonly RoleId[]): Promise<readonly Role[]>;
}

/**
 * La proyeccion agregada de permisos efectivos de una membresia (S12, T15).
 *
 * `rolePermissionKeys` es la union cruda de lo que nombran los roles de la membresia: incluye claves
 * desactivadas y retiradas, porque la guarda anti-escalada necesita comparar contra lo que el rol
 * define y no contra lo que concede (D21).
 *
 * `effectivePermissionKeys` es lo que la base concede hoy: solo claves cuyo `permission.status` es
 * `active` y que la compania no desactivo en `company_disabled_permission`. La interseccion con el
 * catalogo del host la sigue aplicando `PermissionContext` al construir el contexto.
 */
export interface EffectivePermissionsProjection {
  readonly membership: Membership;
  readonly rolePermissionKeys: readonly string[];
  readonly effectivePermissionKeys: readonly string[];
}

/**
 * Lectura agregada de membresia y permisos efectivos (S12, T15).
 *
 * Resuelve en **una sola** lectura lo que `MembershipRepository.findByCompanyAndUser`,
 * `RolePermissionReader.findByIds` y `CompanyPermissionRepository.listDisabled` resolverian en tres
 * viajes: la membresia con sus roles, la union cruda de claves de `role_permission` y la union
 * efectiva que pasa por `permission` activo y resta `company_disabled_permission`.
 *
 * No cachea nada: cada llamada lee el estado actual, asi que un cambio de permisos o la revocacion de
 * una sesion se ven en el siguiente request aunque haya varias instancias del backend (S12).
 */
export interface EffectivePermissionReader {
  findByCompanyAndUser(
    companyId: CompanyId,
    userId: UserId,
  ): Promise<EffectivePermissionsProjection | null>;
}

/**
 * Los roles de una compania (D17, S6, S13).
 *
 * Un rol pertenece siempre a una compania, asi que **toda** lectura dice de que compania esta
 * leyendo: el adaptador resuelve con claves compuestas `(company_id, role_id)` (D35) y el limite
 * entre inquilinos no se cruza ni por un id repetido (L15). Por eso `findByIds` recibe la compania y
 * no solo los ids.
 *
 * `listByCompany` es la lectura del CRUD de roles y de la coleccion completa que necesita la guarda
 * anti-escalada (D23). `findByIds` es la de resolver permisos: se le pasan los ids que la membresia
 * ya tiene y devuelve solo los que existen en esa compania, sin preguntar por el resto. `findById` es
 * la de la administracion: crear, editar, borrar y asignar necesitan **un** rol y necesitan saber si
 * esta en la compania antes de tocarlo (D35).
 *
 * `insert` es un alta y no un upsert; `update` reemplaza un rol **ya guardado** con el mismo id —
 * cambiarle los permisos es un rol nuevo que se escribe encima (S13)—; `delete` borra por compania e
 * id, y si un rol se puede borrar lo decide el caso de uso con `Role.assertCanBeDeleted` (S16, D20).
 *
 * `countMembers` es el numero que el error del borrado nombra (S16, D20): cuantos miembros usan el rol.
 * Cuenta **asignaciones** de `membership_role` y no miembros activos, porque una membresia dada de
 * baja sigue apuntando al rol y la clave foranea compuesta de D35 sigue ahi: borrar el rol romperia esa
 * fila. El adaptador lo resuelve con un `COUNT` (T14), no trayendo filas para contarlas (L11).
 */
export interface RoleRepository extends RolePermissionReader {
  listByCompany(companyId: CompanyId): Promise<readonly Role[]>;

  findById(companyId: CompanyId, roleId: RoleId): Promise<Role | null>;

  findByIds(companyId: CompanyId, roleIds: readonly RoleId[]): Promise<readonly Role[]>;

  countMembers(companyId: CompanyId, roleId: RoleId): Promise<number>;

  insert(role: Role): Promise<void>;

  update(role: Role): Promise<void>;

  delete(companyId: CompanyId, roleId: RoleId): Promise<void>;
}

/**
 * Los permisos que una compania **desactivo** (S17, D21, D35).
 *
 * La compania no borra permisos ni inventa claves: desactiva un subconjunto del catalogo que el host
 * registro, guardando una fila en `company_disabled_permission`. Desactivar nunca borra el permiso ni
 * la asignacion que un rol tenia sobre el; habilitar lo restaura sin perder nada (D21). Lo unico que
 * cambia entre desactivado y habilitado es si la clave concede.
 *
 * `listDisabled` es la lectura de la resolucion de permisos (D27): se pide **una vez** por request,
 * junto con los roles, y nunca una consulta por clave (L11). Las claves llegan como texto porque el
 * adaptador lee filas, no objetos del dominio; una clave que ya no esta en el catalogo simplemente no
 * coincide con nada de lo concedido.
 *
 * `disable` y `enable` son las dos escrituras. Reciben `PermissionKey` y no texto libre: lo que
 * entra al catalogo de una compania ya paso por la forma del identificador persistido (D35), asi que
 * una clave mal escrita no puede llegar a la tabla. Los casos de uso que las usan
 * (`disablePermission`/`enablePermission`) son de la segunda mitad de T11, con la guarda de D21 sobre
 * `canDisable`.
 */
export interface CompanyPermissionRepository {
  listDisabled(companyId: CompanyId): Promise<readonly string[]>;

  disable(companyId: CompanyId, permissionKey: PermissionKey): Promise<void>;

  enable(companyId: CompanyId, permissionKey: PermissionKey): Promise<void>;
}

/**
 * La tabla `permission`: el espejo de lo que el host registro al construir el motor (D28, D42).
 *
 * Es una tabla global y no de una compania —el catalogo es del motor entero, no de un inquilino—, asi
 * que ninguna lectura lleva `company_id`.
 *
 * `listStored` devuelve las filas tal como estan, con su estado y su `disableable`: es la entrada de
 * `PlanPermissionSync`, que decide el plan. El adaptador no interpreta nada; una fila retirada llega con
 * `status: "retired"` y es el plan el que sabe que eso significa que la clave volvio o que hay que
 * dejarla como esta.
 *
 * `apply` escribe el plan entero y **solo** el plan: no decide que cambiar ni completa nada de lo que el
 * plan no diga. Las cuatro partes de D28 se escriben en este orden, y el orden importa solo por una cosa:
 * las asignaciones migran a una clave que tiene que existir, asi que el alta y la actualizacion van antes
 * que el `reassign`. Retirar es lo ultimo porque es marcar, no mover.
 *
 *   - `insert`: la fila nueva, con su `disableable` y con `replaces` si la entrada renombro algo. Va como
 *     upsert (`on conflict ... do update`) y no como alta a secas: dos procesos sincronizando a la vez al
 *     arrancar es normal, y el segundo tiene que dejar la fila bien escrita en vez de morir en el unico.
 *   - `update`: `status`, `disableable` y `replaces` de una fila que ya existe.
 *   - `reassign`: las asignaciones de `role_permission` de la clave vieja pasan a la nueva. Una clave
 *     nueva no puede romper el unico `(role_id, permission_key)` cuando el rol ya la tenia, asi que el
 *     adaptador copia primero lo que falta y despues borra lo viejo, todo en la misma transaccion.
 *   - `retire`: `status = 'retired'`. Nunca un `DELETE` (D21): las asignaciones se conservan, dejan de
 *     conceder y la clave no se puede volver a asignar porque el catalogo ya no la registra.
 *
 * **`apply` corre en la transaccion del llamador** (`PermissionUnitOfWork`), y el adaptador ademas la abre
 * si no hay ninguna: media sincronizacion escrita deja un catalogo que dice cosas distintas de las que el
 * host registro, y eso es peor que no haber sincronizado.
 */
export interface PermissionRepository {
  listStored(): Promise<readonly StoredPermissionRow[]>;

  apply(plan: PermissionSyncPlan): Promise<void>;
}

/**
 * La unidad de trabajo de la sincronizacion del catalogo (D28, D42), sin SQL adentro.
 *
 * Existe por una razon de contenido, no de rendimiento: el plan se calcula leyendo la tabla, y escribirlo
 * en otra transaccion deja la ventana en la que otro proceso cambio `permission` entre la lectura y la
 * escritura. Con la lectura y las escrituras en la misma transaccion, lo que se decidio es lo que se
 * escribe.
 *
 * No hay `runLocked`: no hay una fila de inquilino que serializar. Dos sincronizaciones simultaneas al
 * arrancar no se pelean por un cupo; el `insert` del adaptador es un upsert justamente para que el que
 * pierde escriba lo mismo que el que gano.
 */
export interface PermissionUnitOfWork {
  run<T>(work: () => Promise<T>): Promise<T>;
}
