import type { Company } from "../../domain/company/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import type { ActorContextProps, ActorContextPorts } from "../authorization/index.js";
import {
  ActorContextError,
  Authorization,
  AuthorizationError,
  resolveActorContext,
} from "../authorization/index.js";
import type { UserRepository } from "../identity/ports.js";
import type { CompanyPermissionRepository, RolePermissionReader } from "../authorization/index.js";
import type {
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
} from "../company/index.js";
import { requireActiveCompany } from "../company/company-guard.js";
import { CompanyManagementError } from "../company/index.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";

/** El permiso que exige administrar la identidad presentacional de la compania (A8, D21). */
export const COMPANY_SETTINGS_WRITE_PERMISSION = "identity.company.settings.write";

/** Lo que pide el host para renombrar una compania (S8, D15). */
export interface RenameCompanyInput {
  readonly companyId: string;
  readonly name: string;
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La compania con su nombre nuevo y los eventos del hecho (D36: no hay eventos nuevos). */
export interface RenameCompanyResult {
  readonly company: Company;
  readonly events: readonly IdentityEvent[];
}

/**
 * Renombrar una compania (S8, A8, D15).
 *
 * El nombre es columna propia y no parte del jsonb. El caso de uso toma el bloqueo de la compania
 * antes de leer y de escribir, resuelve al actor ahi adentro y exige `identity.company.settings.write`
 * cuando el conjunto de permisos ya es el vigente. El slug no se toca: cambiarlo es otra decision.
 */
export class RenameCompany {
  private constructor() {}

  static async execute(
    companies: CompanyRepository,
    memberships: MembershipRepository,
    users: UserRepository,
    roles: RolePermissionReader,
    companyPermissions: CompanyPermissionRepository,
    catalog: PermissionCatalog,
    unitOfWork: CompanyUnitOfWork,
    clock: Clock,
    input: RenameCompanyInput,
    audit?: AuditWriter,
  ): Promise<RenameCompanyResult> {
    const companyId = new CompanyId(input.companyId);
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        const current = await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;
        Authorization.require(actor.permissions, COMPANY_SETTINGS_WRITE_PERMISSION);

        const renamed = current.rename(input.name);
        await companies.updateName(companyId, renamed.name);

        const now = clock.now();
        await audit?.record(
          AuditEntry.accepted({
            action: "company.renamed",
            resourceType: "company",
            resourceId: companyId.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            changes: [{ field: "name", from: current.name, to: renamed.name }],
            correlationId: input.correlationId,
          }),
        );

        return { company: renamed, events: IdentityEvents.of() };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof AuthorizationError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "company.renamed",
            resourceType: "company",
            resourceId: companyId.value,
            occurredAt: clock.now().getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
