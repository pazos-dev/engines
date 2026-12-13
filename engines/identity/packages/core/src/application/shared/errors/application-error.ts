import { DomainError } from "../../../domain/shared/errors/domain-error.js";

/**
 * Raiz de los errores de la capa de aplicacion.
 *
 * DomainError -> ApplicationError -> error del caso de uso. Un caso de uso falla por una decision
 * que el dominio por si solo no puede tomar: si el correo ya tiene dueno, si el token presentado
 * corresponde a una sesion, si una lectura necesita un puerto. Sigue siendo un error de negocio,
 * asi que el adaptador lo atrapa con la misma raiz que los del dominio.
 *
 * Cuando la falla es de un agregado concreto, el caso de uso lanza el error de ese agregado
 * (`EmailError.invalid()`) en vez de inventar una jerarquia paralela: quien atrapa el error del
 * agregado cubre tambien lo que resolvio la capa de aplicacion.
 */
export class ApplicationError extends DomainError {}
