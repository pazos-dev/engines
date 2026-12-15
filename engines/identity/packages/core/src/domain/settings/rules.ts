import type { SettingsTheme } from "./dto.js";

/**
 * Tope del jsonb completo (D14).
 *
 * Cuatro kilobytes es lo que entra en una fila sin volverla un deposito de datos: lo que no entra no
 * es configuracion, es contenido, y el contenido no vive en el motor de identidad.
 */
export const MAX_SETTINGS_BYTES = 4096;

/** D42: la version arranca en uno. Un `0` no es una version, es un campo que nadie completo. */
export const MIN_SCHEMA_VERSION = 1;

/**
 * Version vigente de la forma persistida (D42, S8).
 *
 * La v1 se escribio sin migracion explicita; la v2 es la forma versionada que se valida y se migra
 * al rehidratar. Un valor mayor al vigente es de un binario mas nuevo y no se interpreta.
 */
export const CURRENT_SETTINGS_SCHEMA_VERSION = 2;

/** Claves que un patch de compania puede tocar: `name`, `schemaVersion` y el resto no son patch. */
export const COMPANY_SETTINGS_PATCH_KEYS: readonly string[] = [
  "colors",
  "locale",
  "logoUrl",
  "theme",
];

/** Claves que un patch de usuario puede tocar. */
export const USER_SETTINGS_PATCH_KEYS: readonly string[] = ["locale", "theme"];

type SettingsMigration = (props: Record<string, unknown>) => Record<string, unknown>;

/**
 * Migraciones de forma de las settings, de una version a la siguiente (D42, S8).
 *
 * La v1 tenia la misma forma presentacional que la v2; el paso solo sella la version nueva. Un
 * cambio futuro de forma agrega su paso aca y `resolveSchemaVersion` lo aplica en cadena.
 */
const SETTINGS_MIGRATIONS: ReadonlyMap<number, SettingsMigration> = new Map([
  [1, (props) => ({ ...props, schemaVersion: 2 })],
]);

export type SettingsVersionResolution =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid"; readonly value: unknown }
  | { readonly kind: "unsupported"; readonly value: unknown }
  | { readonly kind: "supported"; readonly props: Record<string, unknown> };

/** Las claves de la forma de compania. `name` no figura: es columna propia (D15). */
export const COMPANY_SETTINGS_KEYS: readonly string[] = [
  "colors",
  "locale",
  "logoUrl",
  "schemaVersion",
  "theme",
];

/** Las claves de la forma del usuario (S12). */
export const USER_SETTINGS_KEYS: readonly string[] = ["locale", "schemaVersion", "theme"];

/** Las claves de un objeto de colores (S11). */
export const SETTINGS_COLOR_KEYS: readonly string[] = ["accent", "primary"];

const THEMES: readonly SettingsTheme[] = ["light", "dark", "system"];

/** `#rrggbb`: seis digitos hexadecimales. La caja no cambia el color; ver `normalizeHexColor`. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Idioma de dos o tres letras y, opcional, region de dos. Se valida ya normalizado. */
const LOCALE_TAG = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;

/**
 * Url absoluta `https://`. El `@` queda afuera de la autoridad a proposito: una credencial guardada
 * en las settings es un secreto en un jsonb, y un secreto bearer no se persiste asi (regla del motor).
 * El puerto, si lo hay, son digitos y uno solo: que sea un puerto de verdad (1..65535) lo decide
 * `isHttpsUrl`, que es la unica que conoce el rango.
 */
const HTTPS_URL = /^https:\/\/[^\s/?#@:]+(?::[0-9]+)?(?:[/?#]\S*)?$/i;

/** Tope de un puerto en una url: el `0` no es un puerto al que se le pueda pedir un logo. */
const MAX_URL_PORT = 65535;

/**
 * Reglas de las settings: la forma que comparten `CompanySettings` y `UserSettings` (D14).
 *
 * Son funciones puras sobre valores sin validar: cada clase decide que error nombra la violacion y
 * distingue "no vino" de "vino mal" (L13), que es lo que este modulo no puede decidir por ella.
 */
export class SettingsRules {
  private constructor() {}

  /**
   * Un objeto plano: ni `null`, ni lista, ni una instancia de clase.
   *
   * La comprobacion del prototipo es la que hace la diferencia: `new Date()` tambien es un `object`, y
   * aceptarlo dejaria entrar un valor que solo puede venir de un error de quien llama.
   */
  static isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return false;
    }

    const prototype: unknown = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
  }

  /** La primera clave que la forma no conoce, si hay alguna. */
  static firstUnknownKey(value: object, allowed: readonly string[]): string | undefined {
    return Object.keys(value).find((key) => !allowed.includes(key));
  }

  /** Un entero de uno en adelante: `0`, `1.5` y `"1"` no son versiones de nada. */
  static isSchemaVersion(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= MIN_SCHEMA_VERSION;
  }

  /**
   * Resuelve la version de un payload y aplica las migraciones hasta la vigente (D42, S8).
   *
   * Ausente, invalida, desconocida y futura son resultados distintos para que cada value object
   * nombre su error. Una version vieja se migra en cadena; una que este por delante del binario o
   * sin paso de migracion se rechaza en vez de adivinar.
   */
  static resolveSchemaVersion(props: Record<string, unknown>): SettingsVersionResolution {
    const raw = props.schemaVersion;

    if (raw === undefined) {
      return { kind: "missing" };
    }

    if (!SettingsRules.isSchemaVersion(raw)) {
      return { kind: "invalid", value: raw };
    }

    if (raw > CURRENT_SETTINGS_SCHEMA_VERSION) {
      return { kind: "unsupported", value: raw };
    }

    let migrated = { ...props };
    let version = raw;

    while (version < CURRENT_SETTINGS_SCHEMA_VERSION) {
      const step = SETTINGS_MIGRATIONS.get(version);

      if (step === undefined) {
        return { kind: "unsupported", value: raw };
      }

      migrated = step(migrated);
      version += 1;
      migrated = { ...migrated, schemaVersion: version };
    }

    return { kind: "supported", props: migrated };
  }

  static isTheme(value: unknown): value is SettingsTheme {
    return THEMES.includes(value as SettingsTheme);
  }

  static isHexColor(value: unknown): value is string {
    return typeof value === "string" && HEX_COLOR.test(value);
  }

  /**
   * El color se guarda en minusculas.
   *
   * `#FFAA00` y `#ffaa00` son el mismo color y la forma tiene que persistir uno solo: si cada vez se
   * guardara la caja que mando el cliente, dos settings equivalentes no compararian iguales. Minusculas
   * es la forma en que el color se escribe en css y la que ya usa `Email` para su normalizacion.
   */
  static normalizeHexColor(value: string): string {
    return value.toLowerCase();
  }

  static isLocaleTag(value: unknown): value is string {
    return typeof value === "string" && LOCALE_TAG.test(SettingsRules.normalizeLocaleTag(value));
  }

  /**
   * Idioma en minusculas y region en mayusculas, que es como se escribe una etiqueta BCP-47.
   *
   * La caja de entrada no se rechaza —`ES-ar` es la misma etiqueta que `es-AR` y se normaliza—, pero
   * una etiqueta con mas de dos partes o con partes que no son letras no se puede normalizar: se
   * devuelve vacio y la forma la rechaza, en vez de recortarla a algo que el humano no escribio.
   */
  static normalizeLocaleTag(value: string): string {
    const parts = value.trim().split("-");

    if (parts.length > 2) {
      return "";
    }

    const [language = "", region] = parts;
    const normalizedLanguage = language.toLowerCase();

    return region === undefined
      ? normalizedLanguage
      : `${normalizedLanguage}-${region.toUpperCase()}`;
  }

  static isHttpsUrl(value: unknown): value is string {
    if (typeof value !== "string") {
      return false;
    }

    const trimmed = value.trim();

    if (!HTTPS_URL.test(trimmed)) {
      return false;
    }

    // La forma ya garantizo que el puerto, si existe, son digitos y uno solo: queda el rango.
    const authority = trimmed.slice("https://".length).split(/[/?#]/)[0] ?? "";
    const colon = authority.indexOf(":");

    if (colon === -1) {
      return true;
    }

    const port = Number.parseInt(authority.slice(colon + 1), 10);

    return port >= 1 && port <= MAX_URL_PORT;
  }

  /** UTF-8, que es lo que ocupa el jsonb: un caracter acentuado no mide lo mismo que una `a`. */
  static utf8ByteLength(value: string): number {
    let bytes = 0;

    for (const character of value) {
      const codePoint = character.codePointAt(0) ?? 0;
      bytes += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x1_0000 ? 3 : 4;
    }

    return bytes;
  }

  /**
   * El largo en bytes de `jsonb::text` (el check de la base mide `octet_length(value::text)`, no el
   * JSON compacto): PostgreSQL escribe un espacio despues de `:` y despues de `,`.
   */
  static jsonbTextByteLength(value: unknown): number {
    return SettingsRules.utf8ByteLength(jsonbText(value));
  }
}

function jsonbText(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => jsonbText(entry)).join(", ")}]`;
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}: ${jsonbText(record[key])}`);

    return `{${entries.join(", ")}}`;
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }

  return "null";
}
