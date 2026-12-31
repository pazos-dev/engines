/** Reloj inyectado por el host para sellar instantes sin leer el reloj en el dominio. */
export interface Clock {
  now(): Date;
}

/** Generador de identificadores opacos del host. */
export interface IdGenerator {
  newId(): string;
}
