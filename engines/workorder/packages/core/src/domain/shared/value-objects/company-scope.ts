import { CompanyScopeError } from "../errors/company-scope-error.js";
import { TextRules } from "../rules/text.js";

/** Ambito ya autorizado que entrega el host: empresa opaca y actor para la auditoria. */
export class CompanyScope {
  readonly companyId: string;
  readonly actorId?: string;

  constructor(companyId: unknown, actorId?: unknown) {
    this.companyId = TextRules.requireText(companyId, () => CompanyScopeError.invalidCompanyId());
    if (actorId !== undefined) {
      this.actorId = TextRules.requireText(actorId, () => CompanyScopeError.invalidActorId());
    }
    Object.freeze(this);
  }

  static from(value: unknown): CompanyScope {
    if (value instanceof CompanyScope) {
      return value;
    }
    const { companyId, actorId } = (value ?? {}) as { companyId?: unknown; actorId?: unknown };
    return new CompanyScope(companyId, actorId);
  }
}
