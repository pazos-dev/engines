import { DomainError } from "../shared/errors/domain-error.js";
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  MAX_SETTINGS_BYTES,
  MIN_SCHEMA_VERSION,
} from "./rules.js";

/**
 * Raiz de los errores de `CompanySettings` (D8).
 *
 * Un solo error con constructores nombrados: quien atrapa cubre cualquier regla rota de la forma con
 * un import y cada caso conserva su nombre. El mensaje de `logoUrl` es el unico que no repite el
 * valor: una url puede ser un texto largo y el campo alcanza para saber que fallo.
 */
export class CompanySettingsError extends DomainError {
  static invalidPayload(value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings must be a plain object, got ${String(value)}`,
      "InvalidCompanySettingsPayloadError",
    );
  }

  static unknownKey(key: string): CompanySettingsError {
    return new CompanySettingsError(
      `unknown company settings key ${key}`,
      "UnknownCompanySettingsKeyError",
    );
  }

  static unknownColorKey(key: string): CompanySettingsError {
    return new CompanySettingsError(
      `unknown company settings colour key ${key}`,
      "UnknownCompanySettingsColorKeyError",
    );
  }

  static missingSchemaVersion(): CompanySettingsError {
    return new CompanySettingsError(
      `company settings need a schemaVersion of ${MIN_SCHEMA_VERSION} or more`,
      "MissingCompanySettingsSchemaVersionError",
    );
  }

  static invalidSchemaVersion(value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings schemaVersion must be an integer of ${MIN_SCHEMA_VERSION} or more, got ${String(value)}`,
      "InvalidCompanySettingsSchemaVersionError",
    );
  }

  static unsupportedSchemaVersion(
    value: unknown,
    current = CURRENT_SETTINGS_SCHEMA_VERSION,
  ): CompanySettingsError {
    return new CompanySettingsError(
      `company settings schemaVersion ${String(value)} is not supported; the current version is ${current}`,
      "UnsupportedCompanySettingsSchemaVersionError",
    );
  }

  static invalidTheme(value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings theme must be light, dark or system, got ${String(value)}`,
      "InvalidCompanySettingsThemeError",
    );
  }

  static invalidColors(value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings colors must be a plain object, got ${String(value)}`,
      "InvalidCompanySettingsColorsError",
    );
  }

  static invalidColor(field: string, value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings colors.${field} must be a #rrggbb colour, got ${String(value)}`,
      "InvalidCompanySettingsColorError",
    );
  }

  static invalidLocale(value: unknown): CompanySettingsError {
    return new CompanySettingsError(
      `company settings locale must be a language tag like es or es-AR, got ${String(value)}`,
      "InvalidCompanySettingsLocaleError",
    );
  }

  static invalidLogoUrl(): CompanySettingsError {
    return new CompanySettingsError(
      "company settings logoUrl must be an absolute https url without credentials",
      "InvalidCompanySettingsLogoUrlError",
    );
  }

  static tooLarge(bytes: number): CompanySettingsError {
    return new CompanySettingsError(
      `company settings cannot exceed ${MAX_SETTINGS_BYTES} bytes, got ${bytes}`,
      "CompanySettingsTooLargeError",
    );
  }
}

/**
 * Raiz de los errores de `UserSettings` (D8, S12).
 *
 * Mismos casos que la forma de la compania menos los que no existen en esta: colores y logo. La
 * version y el tema comparten el criterio, asi que un valor que la compania rechaza el usuario tambien.
 */
export class UserSettingsError extends DomainError {
  static invalidPayload(value: unknown): UserSettingsError {
    return new UserSettingsError(
      `user settings must be a plain object, got ${String(value)}`,
      "InvalidUserSettingsPayloadError",
    );
  }

  static unknownKey(key: string): UserSettingsError {
    return new UserSettingsError(`unknown user settings key ${key}`, "UnknownUserSettingsKeyError");
  }

  static missingSchemaVersion(): UserSettingsError {
    return new UserSettingsError(
      `user settings need a schemaVersion of ${MIN_SCHEMA_VERSION} or more`,
      "MissingUserSettingsSchemaVersionError",
    );
  }

  static invalidSchemaVersion(value: unknown): UserSettingsError {
    return new UserSettingsError(
      `user settings schemaVersion must be an integer of ${MIN_SCHEMA_VERSION} or more, got ${String(value)}`,
      "InvalidUserSettingsSchemaVersionError",
    );
  }

  static unsupportedSchemaVersion(
    value: unknown,
    current = CURRENT_SETTINGS_SCHEMA_VERSION,
  ): UserSettingsError {
    return new UserSettingsError(
      `user settings schemaVersion ${String(value)} is not supported; the current version is ${current}`,
      "UnsupportedUserSettingsSchemaVersionError",
    );
  }

  static invalidTheme(value: unknown): UserSettingsError {
    return new UserSettingsError(
      `user settings theme must be light, dark or system, got ${String(value)}`,
      "InvalidUserSettingsThemeError",
    );
  }

  static invalidLocale(value: unknown): UserSettingsError {
    return new UserSettingsError(
      `user settings locale must be a language tag like es or es-AR, got ${String(value)}`,
      "InvalidUserSettingsLocaleError",
    );
  }

  static tooLarge(bytes: number): UserSettingsError {
    return new UserSettingsError(
      `user settings cannot exceed ${MAX_SETTINGS_BYTES} bytes, got ${bytes}`,
      "UserSettingsTooLargeError",
    );
  }
}
