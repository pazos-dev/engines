/**
 * Raiz de todos los errores de negocio del core.
 *
 * Quien llama puede atrapar `DomainError` y cubrir cualquier regla rota sin conocer el catalogo
 * de errores; los adaptadores lo traducen a su propio vocabulario. El nombre identifica el caso
 * concreto aunque la clase sea la misma.
 */
export class DomainError extends Error {
  constructor(message: string, name: string = new.target.name) {
    super(message);
    this.name = name;
  }
}
