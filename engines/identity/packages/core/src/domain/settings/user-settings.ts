import type { Mutable, SettingsTheme, UserSettingsPatch, UserSettingsProps } from "./dto.js";
import { UserSettingsError } from "./errors.js";
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  MAX_SETTINGS_BYTES,
  SettingsRules,
  USER_SETTINGS_KEYS,
  USER_SETTINGS_PATCH_KEYS,
} from "./rules.js";

/**
 * Configuracion propia del usuario (S12, D14).
 *
 * La misma forma cerrada que las settings de la compania, con menos campos: tema e idioma. Nada de
 * colores, de logo ni del nombre: lo que no esta en la lista se rechaza, aca y al rehidratar.
 *
 * T6 no engancha estas settings a `User`: eso cambia su constructor y es otra tarea.
 */
export class UserSettings {
  readonly schemaVersion: number;
  readonly theme: SettingsTheme | undefined;
  readonly locale: string | undefined;

  constructor(props: UserSettingsProps) {
    if (!SettingsRules.isPlainObject(props)) {
      throw UserSettingsError.invalidPayload(props);
    }

    // L13: ausente y presente-pero-invalida son errores distintos y ninguno se completa con un default.
    const resolved = SettingsRules.resolveSchemaVersion(
      props as unknown as Record<string, unknown>,
    );

    if (resolved.kind === "missing") {
      throw UserSettingsError.missingSchemaVersion();
    }

    if (resolved.kind === "invalid") {
      throw UserSettingsError.invalidSchemaVersion(resolved.value);
    }

    if (resolved.kind === "unsupported") {
      throw UserSettingsError.unsupportedSchemaVersion(resolved.value);
    }

    const source = resolved.props;
    const unknownKey = SettingsRules.firstUnknownKey(source, USER_SETTINGS_KEYS);

    if (unknownKey !== undefined) {
      throw UserSettingsError.unknownKey(unknownKey);
    }

    this.schemaVersion = CURRENT_SETTINGS_SCHEMA_VERSION;
    this.theme = UserSettings.readTheme(source.theme);
    this.locale = UserSettings.readLocale(source.locale);

    this.assertWithinByteLimit();

    Object.freeze(this);
  }

  /** La configuracion vacia en la version vigente, base de un patch sobre una columna nula. */
  static empty(): UserSettings {
    return new UserSettings({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION });
  }

  /** Aplica un patch parcial cerrado: conserva las claves ausentes y revalida el resultado. */
  withPatch(patch: UserSettingsPatch): UserSettings {
    if (!SettingsRules.isPlainObject(patch)) {
      throw UserSettingsError.invalidPayload(patch);
    }

    const unknownKey = SettingsRules.firstUnknownKey(patch, USER_SETTINGS_PATCH_KEYS);

    if (unknownKey !== undefined) {
      throw UserSettingsError.unknownKey(unknownKey);
    }

    return new UserSettings({
      ...this.toJSON(),
      ...patch,
    } as UserSettingsProps);
  }

  /** Rehidrata lo persistido sin completar ni descartar nada en silencio (D14, D42). */
  static fromJSON(value: unknown): UserSettings {
    if (!SettingsRules.isPlainObject(value)) {
      throw UserSettingsError.invalidPayload(value);
    }

    // El payload viene de jsonb: se afirma la forma porque el constructor la valida campo por campo.
    return new UserSettings(value as unknown as UserSettingsProps);
  }

  equals(other: UserSettings): boolean {
    return (
      other instanceof UserSettings &&
      JSON.stringify(this.toJSON()) === JSON.stringify(other.toJSON())
    );
  }

  /** Una copia nueva y normalizada de la forma persistida, con las claves siempre en el mismo orden. */
  toJSON(): UserSettingsProps {
    const json: Mutable<UserSettingsProps> = { schemaVersion: this.schemaVersion };

    if (this.theme !== undefined) {
      json.theme = this.theme;
    }

    if (this.locale !== undefined) {
      json.locale = this.locale;
    }

    return json;
  }

  /**
   * El tope de D14 vale para las dos formas, aunque hoy no se pueda alcanzar aca: `theme` y `locale`
   * tienen forma acotada, asi que ninguna combinacion llega a 4 KB. Queda como invariante explicita
   * para que un campo de texto libre que se agregue en el futuro no entre sin pasar por el mismo tope.
   */
  private assertWithinByteLimit(): void {
    const bytes = SettingsRules.utf8ByteLength(JSON.stringify(this.toJSON()));

    if (bytes > MAX_SETTINGS_BYTES) {
      throw UserSettingsError.tooLarge(bytes);
    }
  }

  private static readTheme(value: unknown): SettingsTheme | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isTheme(value)) {
      throw UserSettingsError.invalidTheme(value);
    }

    return value;
  }

  private static readLocale(value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isLocaleTag(value)) {
      throw UserSettingsError.invalidLocale(value);
    }

    return SettingsRules.normalizeLocaleTag(value);
  }
}
