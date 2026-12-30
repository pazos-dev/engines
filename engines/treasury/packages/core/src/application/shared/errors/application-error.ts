import { DomainError } from "../../../domain/shared/index.js";

/** Raiz de los errores de la capa de aplicacion; sigue siendo un error de negocio. */
export class ApplicationError extends DomainError {}
