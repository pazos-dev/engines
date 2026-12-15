import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de las configuraciones y del renombre (S8, A8).
 *
 * La administracion de la compania exige el permiso del catalogo y por eso sus negativas son
 * `AuthorizationError`. Las preferencias del usuario son self-service: el unico desacuerdo de
 * identidad es intentar tocar las de otra persona, y tiene nombre propio.
 */
export class SettingsManagementError extends ApplicationError {
  static userSettingsSelfOnly(): SettingsManagementError {
    return new SettingsManagementError(
      "a user can only update their own settings",
      "UserSettingsSelfOnlyError",
    );
  }
}
