import DomainError from "../shared/domainError.js";

/** Servicio o variante cuyos datos violan un invariante del dominio. */
export class InvalidServiceError extends DomainError {
  readonly code = "SERVICE_INVALID";

  constructor(readonly reason: string) {
    super(`Servicio inválido: ${reason}`);
  }
}

/** Dos variantes distintas cubren el mismo equipo con la misma especificidad. */
export class ServiceVariantAmbiguousError extends DomainError {
  readonly code = "SERVICE_VARIANT_AMBIGUOUS";

  constructor(readonly serviceId: string) {
    super(`El servicio ${serviceId} tiene más de una variante que cubre el equipo`);
  }
}
