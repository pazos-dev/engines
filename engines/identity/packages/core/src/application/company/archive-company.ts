import type { Session } from "../../domain/session/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import { AuditEntry } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";
import { recordSessionRevocations, sessionRevokedEvents } from "./session-revocation.js";

/** La compania a archivar. */
export interface ArchiveCompanyInput {
  readonly companyId: string;
  readonly correlationId?: string | undefined;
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
    sessions: SessionRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: ArchiveCompanyInput,
    audit?: AuditWriter,
  ): Promise<CompanyTransitionResult> {
    let revoked: readonly Session[] = [];
    let changedAt = clock.now();

    const { company } = await transitionCompany(
      companies,
      unitOfWork,
      new CompanyId(input.companyId),
      (candidate) => candidate.archive(),
      async (changed) => {
        changedAt = clock.now();
        revoked = await sessions.revokeByCompany(changed.id, changedAt);
        await recordSessionRevocations(audit, revoked, changedAt.getTime(), input.correlationId);
        await audit?.record(
          AuditEntry.accepted({
            action: "company.archived",
            resourceType: "company",
            resourceId: changed.id.value,
            occurredAt: changedAt.getTime(),
            companyId: changed.id.value,
            correlationId: input.correlationId,
          }),
        );
      },
    );

    return { company, events: sessionRevokedEvents(revoked, changedAt.getTime()) };
  }
}
