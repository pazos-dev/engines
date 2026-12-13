import { PermissionCatalogError } from "../../domain/permission/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId, PermissionKey } from "../../domain/shared/index.js";
import { PermissionManagementError } from "./errors.js";
import { PermissionToggleRules } from "./permission-toggle-rules.js";
import type { CompanyPermissionRepository } from "./ports.js";

/** Que clave de que compania (S17, D21). */
export interface DisablePermissionInput {
  readonly companyId: string;
  readonly permissionKey: string;
}

/** La clave que quedo desactivada, ya como identificador validado. */
export interface DisablePermissionResult {
  readonly permissionKey: PermissionKey;
}

/**
 * Desactivar un permiso de esta compania (S17, D21).
 *
 * **Desactivar no borra nada.** Escribe una fila en `company_disabled_permission`; el permiso sigue en
 * el catalogo, el rol sigue nombrando la clave y la asignacion sigue ahi. Lo unico que cambia es que la
 * clave deja de conceder, porque `PermissionContext` le resta lo desactivado (D27). Habilitar la
 * restaura sin perder la asignacion, que es justo lo que D21 pide y lo que un `DELETE` no daria.
 *
 * Dos negativas, en este orden:
 *
 * 1. **D17/D28**: una clave que el host no registro no se desactiva —no hay nada que desactivar— y el
 *    error es el del catalogo (`UnknownPermissionKeyError`), que nombra la clave.
 * 2. **D21**: una clave que el host marco `disableable: false` no se puede desactivar, porque la
 *    compania se quedaria sin forma de revertir sus propias decisiones.
 *
 * La clave entra al puerto como `PermissionKey` y no como texto: lo que se persiste ya paso por la
 * forma del identificador (D35), asi que una clave mal escrita no llega a la tabla. Desactivar algo ya
 * desactivado es un no-op y no un error: la fila es la misma.
 */
export class DisablePermission {
  private constructor() {}

  static async execute(
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    input: DisablePermissionInput,
  ): Promise<DisablePermissionResult> {
    const companyId = new CompanyId(input.companyId);

    if (!PermissionToggleRules.isRegistered(catalog, input.permissionKey)) {
      throw PermissionCatalogError.unknownKey(input.permissionKey);
    }

    const permissionKey = new PermissionKey(input.permissionKey);

    if (!PermissionToggleRules.isDisableable(catalog, permissionKey)) {
      throw PermissionManagementError.notDisableable(permissionKey);
    }

    await companyPermissions.disable(companyId, permissionKey);

    return { permissionKey };
  }
}
