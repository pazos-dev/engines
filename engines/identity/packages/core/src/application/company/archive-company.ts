import { CompanyId } from "../../domain/shared/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";

/** La compania a archivar. */
export interface ArchiveCompanyInput {
  readonly companyId: string;
}

/**
 * Archivar una compania (D30).
 *
 * `archived` es terminal: la compania dejo de existir para el negocio y no vuelve. Sus membresias y su
 * historial quedan —igual que en la baja de un usuario (D41)— porque borrar identidad de gente que
 * opero no es una salida. Suspender es reversible; archivar no, y esa asimetria la decide el agregado.
 *
 * Corre bajo el bloqueo de la compania (D24) por la misma razon que suspender, y tampoco mira quien
 * pide: la guarda de autorizacion es T11.
 */
export class ArchiveCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    input: ArchiveCompanyInput,
  ): Promise<CompanyTransitionResult> {
    return transitionCompany(companies, unitOfWork, new CompanyId(input.companyId), (company) =>
      company.archive(),
    );
  }
}
