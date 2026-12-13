import type { Role } from "../../domain/role/index.js";
import type { CompanyId, PermissionKey, RoleId } from "../../domain/shared/index.js";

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
export interface RoleRepository {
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
