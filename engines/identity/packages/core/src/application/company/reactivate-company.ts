import { CompanyError } from "../../domain/company/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import { CompanyManagementError } from "./errors.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";

/** La compania a reactivar. */
export interface ReactivateCompanyInput {
  readonly companyId: string;
  readonly correlationId?: string | undefined;
}

/**
 * Reactivar una compania suspendida (S8, JD-B-011).
 *
 * La transicion legal la decide `Company.reactivate` (D30): una compania activa o archivada se rechaza
 * con `CompanyTransitionError`. Corre bajo el lock de la compania y audita aceptacion y rechazo.
 */
export class ReactivateCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: ReactivateCompanyInput,
    audit?: AuditWriter,
  ): Promise<CompanyTransitionResult> {
    const companyId = new CompanyId(input.companyId);

    try {
      const { company } = await transitionCompany(
        companies,
        unitOfWork,
        companyId,
        (candidate) => candidate.reactivate(),
        async (changed) => {
          await audit?.record(
            AuditEntry.accepted({
              action: "company.reactivated",
              resourceType: "company",
              resourceId: changed.id.value,
              occurredAt: clock.now().getTime(),
              companyId: changed.id.value,
              correlationId: input.correlationId,
            }),
          );
        },
      );

      return { company, events: IdentityEvents.of() };
    } catch (error) {
      if (error instanceof CompanyError || error instanceof CompanyManagementError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "company.reactivated",
            resourceType: "company",
            resourceId: companyId.value,
            occurredAt: clock.now().getTime(),
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
