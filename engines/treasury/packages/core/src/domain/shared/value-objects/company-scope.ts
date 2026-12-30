import { CompanyScopeError } from "../errors/company-scope-error.js";

/** Props aceptadas por el ambito de empresa. */
export interface CompanyScopeProps {
  readonly companyId: string;
  readonly actorId?: string | undefined;
}

/** Representacion serializada del ambito. */
export interface CompanyScopeJSON {
  readonly companyId: string;
  readonly actorId?: string;
}

/**
 * Ambito ya autorizado que entrega el host: empresa opaca y actor opcional para auditoria.
 * No se infiere ni se cambia sobre la misma instancia; sin empresa valida no hay datos.
 */
export class CompanyScope {
  readonly companyId: string;
  readonly actorId?: string;

  constructor(companyId: unknown, actorId?: unknown) {
    if (typeof companyId !== "string" || companyId.trim() === "") {
      throw CompanyScopeError.invalidCompanyId();
    }

    if (actorId !== undefined) {
      if (typeof actorId !== "string" || actorId.trim() === "") {
        throw CompanyScopeError.invalidActorId();
      }
      this.actorId = actorId.trim();
    }

    this.companyId = companyId.trim();
    Object.freeze(this);
  }

  static from(value: unknown): CompanyScope {
    if (value instanceof CompanyScope) {
      return value;
    }

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw CompanyScopeError.invalidCompanyId("company scope must be an object with a companyId");
    }

    const companyId = "companyId" in value ? value.companyId : undefined;
    const actorId = "actorId" in value ? value.actorId : undefined;

    return new CompanyScope(companyId, actorId);
  }

  equals(other: CompanyScope): boolean {
    return (
      other instanceof CompanyScope &&
      this.companyId === other.companyId &&
      this.actorId === other.actorId
    );
  }

  toJSON(): CompanyScopeJSON {
    return this.actorId === undefined
      ? { companyId: this.companyId }
      : { companyId: this.companyId, actorId: this.actorId };
  }
}
