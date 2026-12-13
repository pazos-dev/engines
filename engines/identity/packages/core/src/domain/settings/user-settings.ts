import type { Mutable, SettingsTheme, UserSettingsProps } from "./dto.js";
import { UserSettingsError } from "./errors.js";
import { MAX_SETTINGS_BYTES, SettingsRules, USER_SETTINGS_KEYS } from "./rules.js";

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

    const unknownKey = SettingsRules.firstUnknownKey(props, USER_SETTINGS_KEYS);

    if (unknownKey !== undefined) {
      throw UserSettingsError.unknownKey(unknownKey);
    }

    const schemaVersion: unknown = props.schemaVersion;

    // L13: ausente y presente-pero-invalida son errores distintos y ninguno se completa con un default.
    if (schemaVersion === undefined) {
      throw UserSettingsError.missingSchemaVersion();
    }

    if (!SettingsRules.isSchemaVersion(schemaVersion)) {
      throw UserSettingsError.invalidSchemaVersion(schemaVersion);
    }

    this.schemaVersion = schemaVersion;
    this.theme = UserSettings.readTheme(props.theme);
    this.locale = UserSettings.readLocale(props.locale);

    this.assertWithinByteLimit();

    Object.freeze(this);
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
