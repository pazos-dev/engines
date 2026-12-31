/** Reloj unico del backend (S30): el motor nunca lee uno propio. */
export interface Clock {
  now(): Date;
}

/** Generador de identificadores opacos del host. */
export interface IdGenerator {
  newId(): string;
}
