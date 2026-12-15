import { TextRules } from "../shared/rules/text.js";
import type { CompanyId } from "../shared/value-objects/company-id.js";
import type { Slug } from "../shared/value-objects/slug.js";
import type { CompanyProps, CompanyStatus } from "./dto.js";
import { CompanyError } from "./errors.js";
import { CompanyRules, MAX_COMPANY_NAME_LENGTH } from "./rules.js";

/**
 * Companía: la unidad de tenencia. Guarda su nombre y su slug, no su plan (D18) ni su tema (D14,
 * `CompanySettings` en T6). Inmutable: cada transición devuelve una compañía nueva.
 */
export class Company {
  readonly id: CompanyId;
  readonly name: string;
  readonly slug: Slug;
  readonly status: CompanyStatus;

  constructor(props: CompanyProps) {
    if (!TextRules.isNonEmptyText(props.name)) {
      throw CompanyError.invalidName();
    }

    const name = TextRules.normalizeText(props.name);

    if (!TextRules.isWithinLength(name, MAX_COMPANY_NAME_LENGTH)) {
      throw CompanyError.nameTooLong();
    }

    this.name = name;
    this.id = props.id;
    this.slug = props.slug;
    this.status = props.status === undefined ? "active" : props.status;

    if (!CompanyRules.isStatus(this.status)) {
      throw CompanyError.unknownStatus(this.status);
    }

    Object.freeze(this);
  }

  get isActive(): boolean {
    return this.status === "active";
  }

  get isSuspended(): boolean {
    return this.status === "suspended";
  }

  get isArchived(): boolean {
    return this.status === "archived";
  }

  /** Renombra la compania con la misma regla del constructor; el slug no cambia solo (D15). */
  rename(name: string): Company {
    return new Company({ id: this.id, name, slug: this.slug, status: this.status });
  }

  suspend(): Company {
    return this.transitionTo("suspended");
  }

  reactivate(): Company {
    return this.transitionTo("active");
  }

  archive(): Company {
    return this.transitionTo("archived");
  }

  private transitionTo(status: CompanyStatus): Company {
    if (!CompanyRules.canTransition(this.status, status)) {
      throw CompanyError.cannotTransition(this.status, status);
    }

    return new Company({ id: this.id, name: this.name, slug: this.slug, status });
  }
}
