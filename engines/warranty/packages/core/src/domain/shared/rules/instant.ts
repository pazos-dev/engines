import type { DomainError } from "../errors/index.js";

const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/;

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

  /** Acepta un Date o un texto ISO UTC y devuelve una copia; cualquier otra forma falla. */
  static parseInstant(value: unknown, invalid: () => DomainError): Date {
    if (value instanceof Date) {
      return InstantRules.requireInstant(value, invalid);
    }
    if (typeof value !== "string") {
      throw invalid();
    }
    const match = ISO_UTC.exec(value);
    if (match === null) {
      throw invalid();
    }
    const milliseconds = match[7] ?? "000";
    const normalized = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${milliseconds}Z`;
    const parsed = new Date(normalized);
    if (!InstantRules.isInstant(parsed) || parsed.toISOString() !== normalized) {
      throw invalid();
    }
    return new Date(parsed.getTime());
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
