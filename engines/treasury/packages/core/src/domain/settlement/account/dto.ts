import type { Currency } from "@pazos-dev/money";

/** Datos crudos para registrar una cuenta de caja o banco (DT1). */
export interface CreateAccountDto {
  readonly id: string;
  readonly kind: string;
  readonly currency: Currency;
  readonly state?: string | undefined;
  readonly accountingReference?: string | null | undefined;
}
