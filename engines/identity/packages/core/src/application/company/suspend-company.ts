import type { Session } from "../../domain/session/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import type { SessionRepository } from "../session/index.js";
import { transitionCompany } from "./company-transition.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import type { CompanyRepository, CompanyUnitOfWork } from "./ports.js";
import { recordSessionRevocations, sessionRevokedEvents } from "./session-revocation.js";

/** La compania a suspender. */
export interface SuspendCompanyInput {
  readonly companyId: string;
  readonly correlationId?: string | undefined;
}

/**
 * Suspender una compania (D30).
 *
 * El `Clock` del host entra por parametro desde T13: el evento que este caso de uso devuelve lleva el
 * instante del hecho, y el core no lee el reloj (L20).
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
 * Devuelve `CompanySuspended` en el mismo resultado (T13, D36): el evento es dato, no una emision, y
 * por eso se arma recien cuando la transicion salio bien. Un rechazo del agregado no devuelve nada y
 * entonces no hay evento a medias que nadie pueda haber consumido.
 *
 * Lo que **no** hace: no mira quien pide la suspension. Eso es autorizacion, y es T11 (`require`). El
 * core no puede inventar esa guarda aca sin partirla en dos lugares.
 */
export class SuspendCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    sessions: SessionRepository,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: SuspendCompanyInput,
    audit?: AuditWriter,
  ): Promise<CompanyTransitionResult> {
    let revoked: readonly Session[] = [];
    let changedAt = clock.now();

    const { company } = await transitionCompany(
      companies,
      unitOfWork,
      new CompanyId(input.companyId),
      (candidate) => candidate.suspend(),
      async (changed) => {
        changedAt = clock.now();
        revoked = await sessions.revokeByCompany(changed.id, changedAt);
        await recordSessionRevocations(audit, revoked, changedAt.getTime(), input.correlationId);
        await audit?.record(
          AuditEntry.accepted({
            action: "company.suspended",
            resourceType: "company",
            resourceId: changed.id.value,
            occurredAt: changedAt.getTime(),
            companyId: changed.id.value,
            correlationId: input.correlationId,
          }),
        );
      },
    );

    return {
      company,
      events: IdentityEvents.of(
        IdentityEvents.companySuspended({
          companyId: company.id.value,
          occurredAt: changedAt.getTime(),
        }),
        ...sessionRevokedEvents(revoked, changedAt.getTime()),
      ),
    };
  }
}
