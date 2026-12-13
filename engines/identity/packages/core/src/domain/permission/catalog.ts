import type { PermissionDefinition } from "./dto.js";
import { PermissionCatalogError } from "./errors.js";
import { PermissionKey } from "../shared/value-objects/permission-key.js";

/** Una compania puede desactivar una clave del catalogo salvo que el host diga lo contrario (S17). */
const DISABLEABLE_BY_DEFAULT = true;

/**
 * Una definicion ya resuelta: la clave validada, `disableable` con su valor final y el retiro que
 * declara, si declara alguno.
 */
interface RegisteredPermission {
  readonly key: PermissionKey;
  readonly disableable: boolean;
  readonly replaces?: PermissionKey;
}

/**
 * Catalogo de permisos que el host registra al construir el motor (D28, S17).
 *
 * El motor no conoce ninguna clave de negocio: el registro completo entra por el constructor y aca
 * solo se valida su forma y su consistencia. Una clave que alguna entrada declara en `replaces` queda
 * retirada: no se registra (`has` es `false`), no concede nada y solo se nombra en `replacementFor`
 * para que el adaptador migre las asignaciones existentes (T14).
 *
 * Lo que no vive aca, a proposito: la lista de claves desactivadas por compania (T11, D21) y la
 * autorizacion `can()`/`require()` con `AuthorizationError` (T11, D29). El catalogo dice que existe y
 * si se puede desactivar; no decide quien lo tiene.
 */
export class PermissionCatalog {
  private readonly byKey: ReadonlyMap<string, RegisteredPermission>;
  private readonly replacedBy: ReadonlyMap<string, PermissionKey>;
  private readonly registeredKeys: readonly string[];

  constructor(definitions: readonly PermissionDefinition[]) {
    if (!Array.isArray(definitions)) {
      throw PermissionCatalogError.invalidDefinitions(definitions);
    }

    const entries = definitions.map((definition) => PermissionCatalog.resolve(definition));
    const byKey = new Map<string, RegisteredPermission>();

    for (const entry of entries) {
      if (byKey.has(entry.key.value)) {
        throw PermissionCatalogError.duplicateKey(entry.key.value);
      }

      byKey.set(entry.key.value, entry);
    }

    const replacedBy = new Map<string, PermissionKey>();

    for (const entry of entries) {
      if (entry.replaces === undefined) {
        continue;
      }

      const retired = entry.replaces.value;

      // Una clave retirada no es una clave vigente: si alguna entrada la registra, el host esta
      // pidiendo dos catalogos a la vez y la sincronizacion de D28 no tendria a donde migrar.
      if (byKey.has(retired)) {
        throw PermissionCatalogError.replacementIsRegistered(retired);
      }

      if (replacedBy.has(retired)) {
        throw PermissionCatalogError.duplicateReplacement(retired);
      }

      replacedBy.set(retired, entry.key);
    }

    this.byKey = byKey;
    this.replacedBy = replacedBy;
    this.registeredKeys = Object.freeze([...byKey.keys()].toSorted());
    Object.freeze(this);
  }

  /**
   * Una clave que no esta registrada no es una clave, asi que responde `false` en vez de tirar: un rol
   * que todavia nombra una clave retirada no rompe la resolucion de permisos.
   */
  has(key: string | PermissionKey): boolean {
    const text = PermissionCatalog.textOf(key);

    return text !== undefined && this.byKey.has(text);
  }

  /** La clave registrada, o el error concreto para una clave desconocida. */
  require(key: string | PermissionKey): PermissionKey {
    const text = PermissionCatalog.textOf(key);
    const entry = text === undefined ? undefined : this.byKey.get(text);

    if (entry === undefined) {
      throw PermissionCatalogError.unknownKey(key);
    }

    return entry.key;
  }

  /** Las claves vigentes, ordenadas y congeladas: una copia que nadie puede alterar. */
  keys(): readonly string[] {
    return this.registeredKeys;
  }

  /**
   * D21: si la compania puede desactivar la clave. Una clave que no esta en el catalogo no se puede
   * desactivar —no hay nada que desactivar—, asi que responde `false` y no tira.
   */
  canDisable(key: string | PermissionKey): boolean {
    const text = PermissionCatalog.textOf(key);
    const entry = text === undefined ? undefined : this.byKey.get(text);

    return entry === undefined ? false : entry.disableable;
  }

  /** D28: la clave vigente que reemplaza a la retirada, si alguna entrada la declaro. */
  replacementFor(retiredKey: string | PermissionKey): PermissionKey | undefined {
    const text = PermissionCatalog.textOf(retiredKey);

    return text === undefined ? undefined : this.replacedBy.get(text);
  }

  private static resolve(definition: PermissionDefinition): RegisteredPermission {
    if (definition === null || typeof definition !== "object") {
      throw PermissionCatalogError.invalidDefinition(definition);
    }

    const key = new PermissionKey(definition.key);

    // L13: una bandera ausente toma el default; una presente pero invalida, `null` incluido, se
    // rechaza en vez de degradarse a `true` y habilitar una desactivacion que el host no declaro.
    const disableable =
      definition.disableable === undefined ? DISABLEABLE_BY_DEFAULT : definition.disableable;

    if (typeof disableable !== "boolean") {
      throw PermissionCatalogError.invalidDisableable(definition.disableable);
    }

    if (definition.replaces === undefined) {
      return { key, disableable };
    }

    return { key, disableable, replaces: new PermissionKey(definition.replaces) };
  }

  private static textOf(key: string | PermissionKey): string | undefined {
    if (typeof key === "string") {
      return key;
    }

    return key instanceof PermissionKey ? key.value : undefined;
  }
}
