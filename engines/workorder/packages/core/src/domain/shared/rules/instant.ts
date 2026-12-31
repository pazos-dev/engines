import type { DomainError } from "../errors/index.js";

/** Reglas de instante: el dominio nunca lee el reloj, el instante siempre llega de afuera. */
export class InstantRules {
  private constructor() {}

  /** Copia defensiva de un Date con un tiempo real. */
  static requireInstant(value: unknown, invalid: () => DomainError): Date {
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw invalid();
    }
    return new Date(value.getTime());
  }
}
