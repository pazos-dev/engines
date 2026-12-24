/** Raiz de todos los errores de negocio del core de Billing. */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}
