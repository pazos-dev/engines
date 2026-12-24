import type { CompanyScope } from "../../domain/index.js";

/** Reloj inyectado por el host para sellar instantes sin leer el reloj en el dominio. */
export interface Clock {
  now(): Date;
}

/** Generador de identificadores opacos del host. */
export interface IdGenerator {
  newId(): string;
}

/**
 * Unidad de trabajo acotada al ambito de empresa que entrega el host.
 * El trabajo corre en una transaccion unica: la anidada se une a la de afuera.
 */
export interface UnitOfWork {
  run<T>(scope: CompanyScope, work: () => Promise<T>): Promise<T>;
}
