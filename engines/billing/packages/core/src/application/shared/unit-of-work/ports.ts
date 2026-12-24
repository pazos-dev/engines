import type { CompanyScope } from "../../../domain/index.js";

/**
 * Unidad de trabajo acotada al ambito de empresa que entrega el host.
 * El trabajo corre en una transaccion unica: la anidada se une a la de afuera.
 */
export interface UnitOfWork {
  run<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T>;
}
