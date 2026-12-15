import { TextRules } from "../shared/rules/text.js";
import type {
  CompanySettingsPatch,
  CompanySettingsProps,
  Mutable,
  SettingsColors,
  SettingsTheme,
} from "./dto.js";
import { CompanySettingsError } from "./errors.js";
import {
  COMPANY_SETTINGS_KEYS,
  COMPANY_SETTINGS_PATCH_KEYS,
  CURRENT_SETTINGS_SCHEMA_VERSION,
  MAX_SETTINGS_BYTES,
  SETTINGS_COLOR_KEYS,
  SettingsRules,
} from "./rules.js";

/**
 * Configuracion presentacional de una compania (S11, D14).
 *
 * Es un value object cerrado y no un blob: las claves son las de la lista, un tema, un color, un
 * idioma o una url que no cumplen la forma se rechazan, y lo que la forma no conoce —`name` incluido,
 * porque el nombre es columna propia con su regla (D15)— tira error en vez de guardarse. Persistirla
 * es del adaptador; aca se decide que es un conjunto de settings valido, con su `schemaVersion` (D42)
 * y su tope de tamano.
 *
 * T6 no engancha estas settings a `Company` ni a `User`: eso cambia sus constructores y es otra tarea.
 * Hasta entonces la forma se pasa a mano, se compara por valor y se serializa con `toJSON`.
 */
export class CompanySettings {
  readonly schemaVersion: number;
  readonly theme: SettingsTheme | undefined;
  readonly colors: Readonly<SettingsColors> | undefined;
  readonly locale: string | undefined;
  readonly logoUrl: string | undefined;

  constructor(props: CompanySettingsProps) {
    if (!SettingsRules.isPlainObject(props)) {
      throw CompanySettingsError.invalidPayload(props);
    }

    // L13: `schemaVersion` es obligatoria. Ausente es un error con nombre; presente e invalida
    // —`0`, `"1"`, `1.5`, `null`— es otro, y ninguno de los dos se reemplaza por un default.
    const resolved = SettingsRules.resolveSchemaVersion(
      props as unknown as Record<string, unknown>,
    );

    if (resolved.kind === "missing") {
      throw CompanySettingsError.missingSchemaVersion();
    }

    if (resolved.kind === "invalid") {
      throw CompanySettingsError.invalidSchemaVersion(resolved.value);
    }

    if (resolved.kind === "unsupported") {
      throw CompanySettingsError.unsupportedSchemaVersion(resolved.value);
    }

    const source = resolved.props;

    // D14: una clave desconocida no se ignora ni se guarda para despues. Se rechaza aca y al
    // rehidratar, asi lo que la base devuelve nunca trae un campo que el dominio no conoce.
    const unknownKey = SettingsRules.firstUnknownKey(source, COMPANY_SETTINGS_KEYS);

    if (unknownKey !== undefined) {
      throw CompanySettingsError.unknownKey(unknownKey);
    }

    this.schemaVersion = CURRENT_SETTINGS_SCHEMA_VERSION;
    this.theme = CompanySettings.readTheme(source.theme);
    this.colors = CompanySettings.readColors(source.colors);
    this.locale = CompanySettings.readLocale(source.locale);
    this.logoUrl = CompanySettings.readLogoUrl(source.logoUrl);

    this.assertWithinByteLimit();

    Object.freeze(this);
  }

  /** La configuracion vacia en la version vigente, base de un patch sobre una columna nula. */
  static empty(): CompanySettings {
    return new CompanySettings({ schemaVersion: CURRENT_SETTINGS_SCHEMA_VERSION });
  }

  /**
   * Aplica un patch parcial sobre esta configuracion (S8, D14).
   *
   * Solo se tocan las claves presentes en el patch; el resto se conserva. El patch es cerrado: una
   * clave que no sea presentacional —`name`, `schemaVersion`— se rechaza igual que en el payload
   * completo, y el value object resultante vuelve a pasar por todas las reglas.
   */
  withPatch(patch: CompanySettingsPatch): CompanySettings {
    if (!SettingsRules.isPlainObject(patch)) {
      throw CompanySettingsError.invalidPayload(patch);
    }

    const unknownKey = SettingsRules.firstUnknownKey(patch, COMPANY_SETTINGS_PATCH_KEYS);

    if (unknownKey !== undefined) {
      throw CompanySettingsError.unknownKey(unknownKey);
    }

    return new CompanySettings({
      ...this.toJSON(),
      ...patch,
    } as CompanySettingsProps);
  }

  /**
   * Rehidrata lo que la base devolvio (D14, D42).
   *
   * No completa, no recorta y no descarta nada en silencio: un payload que no es un objeto plano, una
   * clave desconocida, un tipo equivocado o un valor fuera de rango tiran el error con nombre. Es el
   * mismo camino de validacion que el constructor, a proposito: no hay dos definiciones de valido.
   */
  static fromJSON(value: unknown): CompanySettings {
    if (!SettingsRules.isPlainObject(value)) {
      throw CompanySettingsError.invalidPayload(value);
    }

    // El payload viene de jsonb: se afirma la forma porque el constructor la valida campo por campo.
    return new CompanySettings(value as unknown as CompanySettingsProps);
  }

  /** Compara por valor: dos settings iguales son la misma configuracion, no dos objetos distintos. */
  equals(other: CompanySettings): boolean {
    return (
      other instanceof CompanySettings &&
      JSON.stringify(this.toJSON()) === JSON.stringify(other.toJSON())
    );
  }

  /**
   * La forma que se persiste, normalizada.
   *
   * Devuelve un objeto nuevo en cada llamada, con los colores como objeto nuevo tambien: quien lo
   * reciba puede mutarlo sin tocar este value object ni lo que ya se guardo. Las claves salen siempre
   * en el mismo orden (`schemaVersion`, `theme`, `colors`, `locale`, `logoUrl`), que es lo que hace que
   * `equals` y el tope de tamano sean comparaciones estables.
   */
  toJSON(): CompanySettingsProps {
    const json: Mutable<CompanySettingsProps> = { schemaVersion: this.schemaVersion };

    if (this.theme !== undefined) {
      json.theme = this.theme;
    }

    if (this.colors !== undefined) {
      json.colors = { ...this.colors };
    }

    if (this.locale !== undefined) {
      json.locale = this.locale;
    }

    if (this.logoUrl !== undefined) {
      json.logoUrl = this.logoUrl;
    }

    return json;
  }

  private assertWithinByteLimit(): void {
    const bytes = SettingsRules.utf8ByteLength(JSON.stringify(this.toJSON()));

    if (bytes > MAX_SETTINGS_BYTES) {
      throw CompanySettingsError.tooLarge(bytes);
    }
  }

  private static readTheme(value: unknown): SettingsTheme | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isTheme(value)) {
      throw CompanySettingsError.invalidTheme(value);
    }

    return value;
  }

  private static readColors(value: unknown): Readonly<SettingsColors> | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isPlainObject(value)) {
      throw CompanySettingsError.invalidColors(value);
    }

    const unknownKey = SettingsRules.firstUnknownKey(value, SETTINGS_COLOR_KEYS);

    if (unknownKey !== undefined) {
      throw CompanySettingsError.unknownColorKey(unknownKey);
    }

    const colors: Mutable<SettingsColors> = {};
    // El orden de las claves es el de la forma: `primary` y despues `accent`.
    const primary = CompanySettings.readColor("primary", value.primary);

    if (primary !== undefined) {
      colors.primary = primary;
    }

    const accent = CompanySettings.readColor("accent", value.accent);

    if (accent !== undefined) {
      colors.accent = accent;
    }

    return Object.freeze(colors);
  }

  private static readColor(field: string, value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isHexColor(value)) {
      throw CompanySettingsError.invalidColor(field, value);
    }

    return SettingsRules.normalizeHexColor(value);
  }

  private static readLocale(value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isLocaleTag(value)) {
      throw CompanySettingsError.invalidLocale(value);
    }

    return SettingsRules.normalizeLocaleTag(value);
  }

  /**
   * La url se guarda recortada y tal como vino: despues del host una url distingue mayusculas, asi
   * que normalizarla cambiaria el recurso que apunta. Solo se valida que sea `https://` absoluta.
   */
  private static readLogoUrl(value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }

    if (!SettingsRules.isHttpsUrl(value)) {
      throw CompanySettingsError.invalidLogoUrl();
    }

    return TextRules.normalizeText(value);
  }
}
