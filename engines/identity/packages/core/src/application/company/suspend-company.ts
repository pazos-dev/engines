import { CompanyId } from "../../domain/shared/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";

/** La compania a suspender. */
export interface SuspendCompanyInput {
  readonly companyId: string;
}

/**
 * Suspender una compania (D30).
 *
 * Una compania suspendida no se archiva, se reactiva; la transicion legal la decide el agregado
 * (`Company.suspend`), que tambien rechaza archivar lo archivado. Este caso de uso no repite la matriz
 * de D30 con un `if`: si la compania no puede suspender, sale el error del agregado con los dos
 * extremos nombrados.
 *
 * Corre bajo el bloqueo de la compania (D24) porque el mismo bloqueo serializa los cambios de estado y
 * los de ownership: suspender una compania mientras alguien la esta archivando no puede dejar dos
 * resultados distintos escritos.
 *
 * Lo que **no** hace: no mira quien pide la suspension. Eso es autorizacion, y es T11 (`require`). El
 * core no puede inventar esa guarda aca sin partirla en dos lugares.
 */
export class SuspendCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    input: SuspendCompanyInput,
  ): Promise<CompanyTransitionResult> {
    return transitionCompany(companies, unitOfWork, new CompanyId(input.companyId), (company) =>
      company.suspend(),
    );
  }
}
