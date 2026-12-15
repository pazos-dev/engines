import type { Session } from "../../domain/session/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import type { Clock } from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";
import { sessionRevokedEvents } from "./session-revocation.js";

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
    sessions: SessionRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: ArchiveCompanyInput,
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
      },
    );

    return { company, events: sessionRevokedEvents(revoked, changedAt.getTime()) };
  }
}
