import DomainError from "./domainError.js";

/** Identificador de compañía vacío o que no es texto: no puede alcanzar ningún catálogo. */
export class InvalidCompanyIdError extends DomainError {
  readonly code = "COMPANY_ID_INVALID";

  constructor(reason = "el id no puede estar vacío") {
    super(`Compañía inválida: ${reason}`);
  }
}

/**
 * Referencia a la compañía dueña de las filas del catálogo.
 *
 * El catálogo no define la compañía ni su formato: guarda una clave opaca con la que otro
 * motor la identifica y la usa para aislar sus filas. Recorta y congela para que dos cargas
 * del mismo identificador se refieran a la misma compañía.
 */
export default class CompanyId {
  readonly value: string;

  constructor(value: string) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new InvalidCompanyIdError();
    }

    this.value = value.trim();
    Object.freeze(this);
  }

  equals(other: CompanyId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
