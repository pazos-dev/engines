import type { PermissionCatalog } from "../../domain/permission/index.js";
import { CompanyId } from "../../domain/shared/index.js";
import { CompanySettings } from "../../domain/settings/index.js";
import type { CompanySettingsPatch } from "../../domain/settings/index.js";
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
import { COMPANY_SETTINGS_WRITE_PERMISSION } from "./rename-company.js";

/** Lo que pide el host para actualizar la configuracion de una compania (S8, A8, D14). */
export interface UpdateCompanySettingsInput {
  readonly companyId: string;
  readonly patch: CompanySettingsPatch;
  readonly actor: ActorContextProps;
  readonly correlationId?: string | undefined;
}

/** La configuracion resultante y los eventos del hecho. */
export interface UpdateCompanySettingsResult {
  readonly settings: CompanySettings;
  readonly events: readonly IdentityEvent[];
}

/**
 * Actualizar tema, colores, idioma o logo de una compania (S8, A8, D14, D15).
 *
 * El patch se aplica sobre lo que hay guardado, leido adentro del bloqueo de la compania: dos
 * actualizaciones simultaneas se serializan y la segunda conserva los campos que su patch no toca.
 * El resultado pasa de nuevo por `CompanySettings`, asi que las claves cerradas, el tope de 4 KB y
 * la version se validan antes de escribir el jsonb. Un `schemaVersion` o un `name` en el patch se
 * rechazan: el nombre es columna propia (D15).
 */
export class UpdateCompanySettings {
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
    input: UpdateCompanySettingsInput,
    audit?: AuditWriter,
  ): Promise<UpdateCompanySettingsResult> {
    const companyId = new CompanyId(input.companyId);
    const ports: ActorContextPorts = { users, memberships, roles, companyPermissions, catalog };
    let actorUserId: string | undefined;

    try {
      return await unitOfWork.runLocked(companyId, async () => {
        await requireActiveCompany(companies, companyId);
        const actor = await resolveActorContext(ports, input.actor, companyId);
        actorUserId = actor.userId.value;
        Authorization.require(actor.permissions, COMPANY_SETTINGS_WRITE_PERMISSION);

        const current = (await companies.findSettings(companyId)) ?? CompanySettings.empty();
        const updated = current.withPatch(input.patch);
        await companies.updateSettings(companyId, updated);

        const now = clock.now();
        await audit?.record(
          AuditEntry.accepted({
            action: "company.settings_updated",
            resourceType: "company",
            resourceId: companyId.value,
            occurredAt: now.getTime(),
            actorUserId,
            companyId: companyId.value,
            correlationId: input.correlationId,
          }),
        );

        return { settings: updated, events: IdentityEvents.of() };
      });
    } catch (error) {
      if (
        error instanceof ActorContextError ||
        error instanceof AuthorizationError ||
        error instanceof CompanyManagementError
      ) {
        await audit?.record(
          AuditEntry.rejected({
            action: "company.settings_updated",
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
