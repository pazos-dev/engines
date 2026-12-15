import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { Role } from "../../domain/role/index.js";
import { CompanyId, RoleId } from "../../domain/shared/index.js";
import type { IdGenerator } from "../shared/index.js";
import type { RoleRepository } from "./ports.js";
import { RoleAuthoringRules } from "./role-authoring-rules.js";

/** El alta de un rol propio de la compania (S13, D17). */
export interface CreateRoleInput {
  /** La compania del actor: el rol nace ahi y no puede nacer en otra (D17, D35). */
  readonly companyId: string;
  readonly name: string;
  /**
   * Las claves del rol. Ausente significa un rol sin permisos —es el default del agregado, no un
   * descarte silencioso—; presente pero invalida la rechaza `Role` con su propio error (L13).
   */
  readonly permissionKeys?: readonly string[];
}

/** El rol como quedo guardado. Objeto propio para que el evento de T13 entre sin cambiar la firma. */
export interface CreateRoleResult {
  readonly role: Role;
}

/**
 * Crear un rol propio de la compania (S6, S13, D17).
 *
 * Dos reglas y ninguna mas, porque crear todavia no le da permisos a nadie:
 *
 * 1. **D17**: cada clave tiene que estar en el catalogo que el host registro. Una clave que no existe
 *    se rechaza aca y no se guarda, porque un rol que nombra claves inexistentes se ve valido en la
 *    tabla y no concede nada: el peor de los dos mundos. El error es el del catalogo
 *    (`UnknownPermissionKeyError`) y nombra la clave.
 * 2. La compania es la del actor. El id no viene del cuerpo de la request sino de la sesion que el host
 *    ya valido, asi que un rol no puede nacer en otro inquilino (D35).
 *
 * Lo que **no** hace: no mira los permisos efectivos del actor. Crear un rol no cambia lo que nadie
 * puede hacer; el rol empieza a conceder cuando se asigna, y ahi —y al reescribir sus claves— manda la
 * guarda de D23 (`RoleGrantRules`).
 *
 * La forma se valida antes que la politica: el agregado normaliza y rechaza una lista mal formada
 * (`null`, una cadena, una clave que no es texto) y recien despues se pregunta por el catalogo, asi el
 * error que sale es el que corresponde al problema real.
 */
export class CreateRole {
  private constructor() {}

  static async execute(
    roles: RoleRepository,
    catalog: PermissionCatalog,
    ids: IdGenerator,
    input: CreateRoleInput,
  ): Promise<CreateRoleResult> {
    const companyId = new CompanyId(input.companyId);
    // Ausente es "sin permisos", que es el default del agregado; `null` no cae aca y lo rechaza `Role`
    // con su propio error (L13).
    const permissionKeys = input.permissionKeys === undefined ? [] : input.permissionKeys;

    const role = new Role({
      id: new RoleId(ids.newId()),
      companyId,
      name: input.name,
      // El inquilino nunca crea un rol de sistema: los base los siembra el motor (D17).
      isSystem: false,
      permissionKeys,
    });

    const unregistered = RoleAuthoringRules.firstUnregisteredKey(catalog, role.permissionKeys);

    if (unregistered !== undefined) {
      throw PermissionCatalogError.unknownKey(unregistered);
    }

    await roles.insert(role);

    return { role };
  }
}
