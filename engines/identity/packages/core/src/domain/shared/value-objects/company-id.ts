import { CompanyIdError } from "../errors/company-id-errors.js";
import { TextRules } from "../rules/text.js";

/**
 * Referencia a una compania del motor.
 *
 * Es el mismo identificador que los motores de negocio reciben como `companyId` sin saber que hay
 * detras: por eso no lleva formato. Se recorta por la misma razon que `UserId`.
 */
export class CompanyId {
  readonly value: string;

  constructor(value: string) {
    if (!TextRules.isNonEmptyText(value)) {
      throw CompanyIdError.invalid();
    }

    this.value = TextRules.normalizeText(value);
    Object.freeze(this);
  }

  equals(other: CompanyId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
