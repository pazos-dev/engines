import { UserId } from "../../domain/shared/index.js";
import { UserSettings } from "../../domain/settings/index.js";
import type { UserSettingsPatch } from "../../domain/settings/index.js";
import { UserLifecycleError } from "../identity/errors.js";
import type { UserRepository, UserUnitOfWork } from "../identity/ports.js";
import { AuditEntry, IdentityEvents } from "../shared/index.js";
import type { AuditWriter, Clock, IdentityEvent } from "../shared/index.js";
import { SettingsManagementError } from "./errors.js";

/** Lo que pide el usuario autenticado para actualizar sus preferencias (S8, A8). */
export interface UpdateUserSettingsInput {
  /** El usuario dueno de las preferencias que se escriben. */
  readonly userId: string;
  /** El usuario que autentico el host: la operacion es self-service, tienen que coincidir. */
  readonly actorUserId: string;
  readonly patch: UserSettingsPatch;
  readonly correlationId?: string | undefined;
}

/** Las preferencias resultantes y los eventos del hecho. */
export interface UpdateUserSettingsResult {
  readonly settings: UserSettings;
  readonly events: readonly IdentityEvent[];
}

/**
 * Actualizar las preferencias presentacionales del usuario autenticado (S8, A8, D14).
 *
 * No tiene permiso de catalogo: el host ya autentico al usuario y la unica regla es que el dueno del
 * recurso sea el actor. El patch parcial se aplica sobre la lectura hecha adentro del bloqueo de la
 * fila del usuario, y el value object revalida claves cerradas, 4 KB y version antes de escribir.
 */
export class UpdateUserSettings {
  private constructor() {}

  static async execute(
    unitOfWork: UserUnitOfWork,
    users: UserRepository,
    clock: Clock,
    input: UpdateUserSettingsInput,
    audit?: AuditWriter,
  ): Promise<UpdateUserSettingsResult> {
    const userId = new UserId(input.userId);
    const actorUserId = new UserId(input.actorUserId);

    try {
      if (!userId.equals(actorUserId)) {
        throw SettingsManagementError.userSettingsSelfOnly();
      }

      return await unitOfWork.runLocked(userId, async () => {
        const user = await users.findById(userId);

        if (user === null) {
          throw UserLifecycleError.notFound(userId);
        }

        const current = (await users.findSettings(userId)) ?? UserSettings.empty();
        const updated = current.withPatch(input.patch);
        await users.updateSettings(userId, updated);

        const now = clock.now();
        await audit?.record(
          AuditEntry.accepted({
            action: "user.settings_updated",
            resourceType: "user",
            resourceId: userId.value,
            occurredAt: now.getTime(),
            actorUserId: actorUserId.value,
            correlationId: input.correlationId,
          }),
        );

        return { settings: updated, events: IdentityEvents.of() };
      });
    } catch (error) {
      if (error instanceof SettingsManagementError) {
        await audit?.record(
          AuditEntry.rejected({
            action: "user.settings_updated",
            resourceType: "user",
            resourceId: userId.value,
            occurredAt: clock.now().getTime(),
            actorUserId: actorUserId.value,
            correlationId: input.correlationId,
          }),
        );
      }

      throw error;
    }
  }
}
