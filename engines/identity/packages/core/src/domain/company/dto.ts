import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { Slug } from "../shared/value-objects/slug.js";

/**
 * Estados de la compania (D30). `archived` es terminal: la compania dejo de existir para el
 * negocio, pero sus membresias e historial quedan (D41 se aplica igual a la baja de un usuario).
 */
export type CompanyStatus = "active" | "suspended" | "archived";

export interface CompanyProps {
  readonly id: CompanyId;
  readonly name: string;
  readonly slug: Slug;
  readonly status?: CompanyStatus;
}
