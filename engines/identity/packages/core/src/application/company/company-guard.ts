import type { Company } from "../../domain/company/index.js";
import type { CompanyId } from "../../domain/shared/index.js";
import { CompanyManagementError } from "./errors.js";
import type { CompanyRepository } from "./ports.js";

/**
 * Exige una compania existente y activa dentro del lock de la mutacion (S3, S8, JD-B-009).
 *
 * La lectura corre adentro de la unidad de trabajo bloqueada: una suspension concurrente no puede
 * colarse entre la lectura y la escritura. Una compania ausente y una inactiva se nombran distinto,
 * pero ninguna se confunde con los errores de contexto de sesion.
 */
export async function requireActiveCompany(
  companies: Pick<CompanyRepository, "findById">,
  companyId: CompanyId,
): Promise<Company> {
  const company = await companies.findById(companyId);

  if (company === null) {
    throw CompanyManagementError.notFound(companyId);
  }

  if (!company.isActive) {
    throw CompanyManagementError.companyNotActive(companyId, company.status);
  }

  return company;
}
