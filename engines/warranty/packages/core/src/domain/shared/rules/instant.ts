import type { DomainError } from "../errors/index.js";

/** Reglas de instante UTC explicito: el dominio nunca lee el reloj del sistema. */
export class InstantRules {
  private constructor() {}

  /** Un instante valido es un Date con un tiempo real. */
  static isInstant(value: unknown): value is Date {
    return value instanceof Date && Number.isFinite(value.getTime());
  }

  /** Copia defensiva de un instante valido; el llamador decide el error si no lo es. */
  static requireInstant(value: unknown, invalid: () => DomainError): Date {
    if (!InstantRules.isInstant(value)) {
      throw invalid();
    }
    return new Date(value.getTime());
  }

  /** Representacion ISO UTC de un instante valido, o null si no es un instante. */
  static toIsoInstant(value: unknown): string | null {
    return InstantRules.isInstant(value) ? value.toISOString() : null;
  }

  /** Fecha calendario UTC YYYY-MM-DD de un instante valido, o null si no es un instante. */
  static toUtcDate(value: unknown): string | null {
    const iso = InstantRules.toIsoInstant(value);
    return iso === null ? null : iso.slice(0, 10);
  }
}
