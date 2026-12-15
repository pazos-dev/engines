import { DomainError } from "../shared/errors/domain-error.js";

/**
 * Raiz de los errores del catalogo de permisos.
 *
 * El catalogo se valida al construir (D28): un registro ambiguo —dos claves iguales, dos entradas
 * reclamando el mismo retiro, una clave retirada que sigue vigente— es un error de configuracion del
 * host, no algo que el motor pueda resolver por su cuenta.
 */
export class PermissionCatalogError extends DomainError {
  static invalidDefinitions(value: unknown): PermissionCatalogError {
    return new PermissionCatalogError(
      `a permission catalog needs a list of definitions, got ${String(value)}`,
      "InvalidPermissionDefinitionsError",
    );
  }

  static invalidDefinition(value: unknown): PermissionCatalogError {
    return new PermissionCatalogError(
      `not a permission definition: ${String(value)}`,
      "InvalidPermissionDefinitionError",
    );
  }

  static invalidDisableable(value: unknown): PermissionCatalogError {
    return new PermissionCatalogError(
      `a permission disableable flag must be a boolean, got ${String(value)}`,
      "InvalidPermissionDisableableError",
    );
  }

  static duplicateKey(key: string): PermissionCatalogError {
    return new PermissionCatalogError(
      `permission key ${key} is registered more than once`,
      "DuplicatePermissionKeyError",
    );
  }

  static replacementIsRegistered(key: string): PermissionCatalogError {
    return new PermissionCatalogError(
      `permission key ${key} is replaced and cannot be registered as current`,
      "ReplacedPermissionKeyIsRegisteredError",
    );
  }

  static duplicateReplacement(key: string): PermissionCatalogError {
    return new PermissionCatalogError(
      `more than one permission replaces ${key}`,
      "DuplicatePermissionReplacementError",
    );
  }

  static unknownKey(value: unknown): PermissionCatalogError {
    return new PermissionCatalogError(
      `permission key ${String(value)} is not registered`,
      "UnknownPermissionKeyError",
    );
  }
}
