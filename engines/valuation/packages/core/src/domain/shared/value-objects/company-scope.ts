import { CompanyScopeError } from "../errors/index.js";
import { TextRules } from "../rules/text.js";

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
 * Los identificadores no se recortan ni se normalizan; sin empresa valida no hay datos.
 */
export class CompanyScope {
  readonly companyId: string;
  readonly actorId?: string;

  constructor(companyId: unknown, actorId?: unknown) {
    if (!TextRules.isNonEmptyText(companyId)) {
      throw CompanyScopeError.invalidCompanyId();
    }

    if (actorId !== undefined) {
      if (!TextRules.isNonEmptyText(actorId)) {
        throw CompanyScopeError.invalidActorId();
      }
      this.actorId = actorId;
    }

    this.companyId = companyId;
    Object.freeze(this);
  }

  static from(value: unknown): CompanyScope {
    if (value instanceof CompanyScope) {
      return value;
    }

    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw CompanyScopeError.invalidCompanyId("company scope must be an object with a companyId");
    }

    const candidate = value as { readonly companyId?: unknown; readonly actorId?: unknown };
    return new CompanyScope(candidate.companyId, candidate.actorId);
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
