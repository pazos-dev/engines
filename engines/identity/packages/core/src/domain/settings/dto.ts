/**
 * Tema elegido por la compania (S11) o por el usuario (S12). `system` delega en el sistema operativo.
 */
export type SettingsTheme = "light" | "dark" | "system";

/** Colores de marca de la compania (S11), cada uno un `#rrggbb`. */
export interface SettingsColors {
  readonly primary?: string;
  readonly accent?: string;
}

/**
 * Configuracion presentacional de la compania (S11, D14).
 *
 * El nombre **no** esta en esta forma: es columna propia de `Company` con su regla (D15). Tampoco hay
 * `schemaVersion` por clave, ni fechas, ni auditoria, ni un objeto libre para lo que venga: la forma es
 * cerrada a proposito.
 */
export interface CompanySettingsProps {
  /** Version de la forma persistida (D42): entero, minimo uno. */
  readonly schemaVersion: number;
  readonly theme?: SettingsTheme;
  readonly colors?: SettingsColors;
  /** Etiqueta de idioma tipo BCP-47: `es`, `es-AR`, `en-US`. */
  readonly locale?: string;
  /** Url absoluta `https://` del logo. */
  readonly logoUrl?: string;
}

/** Configuracion propia del usuario (S12): el tema y el idioma, nada mas. */
export interface UserSettingsProps {
  /** Version de la forma persistida (D42): entero, minimo uno. */
  readonly schemaVersion: number;
  readonly theme?: SettingsTheme;
  /** Etiqueta de idioma tipo BCP-47: `es`, `es-AR`, `en-US`. */
  readonly locale?: string;
}

/**
 * Espejo escribible de un DTO `readonly`.
 *
 * Existe para armar el objeto que devuelve `toJSON`: el value object se construye sobre propiedades
 * de solo lectura, pero la copia que sale hacia el adaptador se arma campo por campo.
 */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Campos presentacionales que un patch de compania puede cambiar (S8, D14). */
export interface CompanySettingsPatch {
  readonly theme?: SettingsTheme | undefined;
  readonly colors?: SettingsColors | undefined;
  readonly locale?: string | undefined;
  readonly logoUrl?: string | undefined;
}

/** Campos presentacionales que un patch de usuario puede cambiar (S8, S12). */
export interface UserSettingsPatch {
  readonly theme?: SettingsTheme | undefined;
  readonly locale?: string | undefined;
}
