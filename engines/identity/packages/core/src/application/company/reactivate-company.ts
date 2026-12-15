import { CompanyError } from "../../domain/company/index.js";
import { OwnershipRules, type Membership } from "../../domain/membership/index.js";
import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import type { ActorContextProps, ActorContextPorts } from "../authorization/index.js";
import {
  ActorContextError,
  Authorization,
  AuthorizationError,
  resolveActorContext,
} from "../authorization/index.js";
import type { CompanyPermissionRepository, RolePermissionReader } from "../authorization/ports.js";
import type { UserRepository } from "../identity/ports.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock } from "../shared/index.js";
import type { CompanyTransitionResult } from "./company-transition.js";
import { CompanyManagementError } from "./errors.js";
import type {
  CompanyOwnerRoleReader,
  CompanyRepository,
  CompanyUnitOfWork,
  MembershipRepository,
} from "./ports.js";

/** El permiso con el que se administra el ciclo de vida y la identidad presentacional (S8). */
const COMPANY_LIFECYCLE_WRITE_PERMISSION = "identity.company.settings.write";

/** La compania a reactivar y quien lo pide (A2, S8). */
export interface ReactivateCompanyInput {
  readonly companyId: string;
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/**
 * Reactivar una compania suspendida (S8, JD-B-011, N6).
 *
 * La transicion legal la decide `Company.reactivate` (D30): una compania activa o archivada se rechaza
 * con `CompanyTransitionError`. Corre bajo el lock de la compania, exige actor activo con el permiso
 * de administracion de compania o con ownership activo, y audita aceptacion y rechazo.
 */
export class ReactivateCompany {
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
    input: ReactivateCompanyInput,
    audit?: AuditWriter,
    owners?: CompanyOwnerRoleReader,
  ): Promise<CompanyTransitionResult> {
    const companyId = new CompanyId(input.companyId);
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      const company = await unitOfWork.runLocked(companyId, async () => {
        const current = await companies.findById(companyId);

        if (current === null) {
          throw CompanyManagementError.notFound(companyId);
        }

        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;

        if (
          !actor.has(COMPANY_LIFECYCLE_WRITE_PERMISSION) &&
          !(await actorIsActiveOwner(actor.membership, companyId, owners))
        ) {
          Authorization.require(actor.permissions, COMPANY_LIFECYCLE_WRITE_PERMISSION);
        }

        const changed = current.reactivate();
        await companies.update(changed);

        const now = clock.now();
        await audit?.record(
          AuditEntry.accepted({
            action: "company.reactivated",
            resourceType: "company",
            resourceId: changed.id.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: changed.id.value,
            correlationId: input.correlationId,
          }),
        );

        return changed;
      });

      return { company, events: IdentityEvents.of() };
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof AuthorizationError ||
        error instanceof CompanyError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "company.reactivated",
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

async function actorIsActiveOwner(
  membership: Membership,
  companyId: CompanyId,
  owners: CompanyOwnerRoleReader | undefined,
): Promise<boolean> {
  if (owners === undefined) {
    return false;
  }

  try {
    const ownerRoleId = await owners.ownerRoleId(companyId);
    return OwnershipRules.isActiveOwner(membership, ownerRoleId);
  } catch {
    // Sin rol owner configurado no hay gobierno que reconocer: el permiso sigue siendo la via.
    return false;
  }
}
