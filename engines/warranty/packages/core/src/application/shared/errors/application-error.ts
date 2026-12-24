import { DomainError } from "../../../domain/index.js";

/** Raiz de los errores de aplicacion; sigue siendo un error de negocio. */
export class ApplicationError extends DomainError {}
