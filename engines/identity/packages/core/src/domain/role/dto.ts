import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { RoleId } from "../shared/value-objects/role-id.js";

/**
 * Un rol pertenece siempre a una compania (D17): no hay roles globales ni herencia entre roles.
 *
 * `isSystem` marca los roles base sembrados (`owner`, `admin`, `member`, `accountant`), que no se
 * pueden borrar. Las claves de permisos son opacas: el catalogo lo registra el host (D28) y el
 * motor no conoce ninguna clave de negocio.
 */
export interface RoleProps {
  readonly id: RoleId;
  readonly companyId: CompanyId;
  readonly name: string;
  readonly isSystem?: boolean;
  readonly permissionKeys?: readonly string[];
}
