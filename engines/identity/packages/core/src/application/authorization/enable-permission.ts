import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, PermissionKey } from "../../domain/shared/index.js";
import { PermissionToggleRules } from "./permission-toggle-rules.js";
import type { CompanyPermissionRepository } from "./ports.js";

/** Que clave de que compania (S17, D21). */
export interface EnablePermissionInput {
  readonly companyId: string;
  readonly permissionKey: string;
}

/** La clave que volvio a conceder, ya como identificador validado. */
export interface EnablePermissionResult {
  readonly permissionKey: PermissionKey;
}

/**
 * Volver a habilitar un permiso que la compania habia desactivado (S17, D21).
 *
 * Habilitar **restaura sin perder asignaciones**: la fila de `company_disabled_permission` se va y los
 * roles que nombraban la clave la vuelven a conceder tal como estaban. Es la contracara exacta de
 * `DisablePermission`, y por eso puede existir: si desactivar hubiera borrado la clave o la asignacion,
 * este caso de uso no tendria que restaurar.
 *
 * Una clave que el host ya no registra se rechaza con el error del catalogo, igual que al desactivar:
 * habilitar una clave inexistente dejaria una fila que no concede nada y que nadie podria limpiar
 * despues. Habilitar una clave que no estaba desactivada es un no-op.
 *
 * No pide la guarda de D21 (`disableable`): esa protege la desactivacion, no la vuelta atras.
 */
export class EnablePermission {
  private constructor() {}

  static async execute(
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    input: EnablePermissionInput,
  ): Promise<EnablePermissionResult> {
    const companyId = new CompanyId(input.companyId);

    if (!PermissionToggleRules.isRegistered(catalog, input.permissionKey)) {
      throw PermissionCatalogError.unknownKey(input.permissionKey);
    }

    const permissionKey = new PermissionKey(input.permissionKey);

    await companyPermissions.enable(companyId, permissionKey);

    return { permissionKey };
  }
}
