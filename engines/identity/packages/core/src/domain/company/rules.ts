import type { CompanyStatus } from "./dto.js";

/** El nombre es columna propia y no parte del jsonb de settings (D15). */
export const MAX_COMPANY_NAME_LENGTH = 120;

/** Transiciones legales de la compania (D30): suspender es reversible, archivar no. */
const TRANSITIONS: Readonly<Record<CompanyStatus, readonly CompanyStatus[]>> = {
  active: ["suspended", "archived"],
  suspended: ["active", "archived"],
  archived: [],
};

const STATUSES: readonly CompanyStatus[] = ["active", "suspended", "archived"];

export class CompanyRules {
  private constructor() {}

  static isStatus(value: unknown): value is CompanyStatus {
    return STATUSES.includes(value as CompanyStatus);
  }

  static canTransition(from: CompanyStatus, to: CompanyStatus): boolean {
    return TRANSITIONS[from].includes(to);
  }
}
