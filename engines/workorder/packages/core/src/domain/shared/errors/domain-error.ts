/** Raiz de todos los errores de dominio del motor de ordenes de trabajo. */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name, options?: ErrorOptions) {
    super(message, options);
    this.name = name;
  }
}
