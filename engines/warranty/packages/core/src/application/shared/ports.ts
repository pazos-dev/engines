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
  /**
   * Abre (o reutiliza) una instantanea de solo lectura para lecturas de varios datasets.
   * Es opcional para stores de compatibilidad; la fachada y las queries usan `runWithReadSnapshot`.
   */
  withReadSnapshot?<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * Ejecuta trabajo de lectura dentro de `withReadSnapshot` cuando el store lo ofrece; si es un
 * fake de compatibilidad sin el metodo, cae al `run` acotado del mismo ambito.
 */
export function runWithReadSnapshot<T>(
  store: UnitOfWork & { readonly scope: CompanyScope },
  work: () => Promise<T>,
): Promise<T> {
  if (typeof store.withReadSnapshot === "function") {
    return store.withReadSnapshot(work);
  }
  return store.run(store.scope, work);
}
