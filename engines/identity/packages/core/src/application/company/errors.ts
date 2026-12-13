import type { CompanyId, Slug } from "../../domain/shared/index.js";
import { ApplicationError } from "../shared/index.js";

/**
 * Raiz de los errores de crear y de mover una compania.
 *
 * Una sola clase con constructores nombrados, como los errores del dominio (D8). Las transiciones que
 * el agregado rechaza **no** se reescriben aca: salen con `CompanyError.cannotTransition`, que es el
 * error del agregado y el que nombra los dos extremos de la transicion (D30).
 *
 * Ningun mensaje lleva un secreto: ni un token de sesion, ni un hash. El slug y el id de la compania
 * si aparecen, porque son la entrada que el host ya tiene.
 */
export class CompanyManagementError extends ApplicationError {
  /**
   * El slug ya es de otra compania.
   *
   * Es lo que el adaptador informa al no poder insertar (D35): el nombre se repite y el slug es su
   * forma en la url, asi que dos companias con el mismo nombre no pueden existir sin que el host elija
   * otro slug. El mensaje nombra el slug y no la compania que lo tiene: quien llama ya lo sabe.
   */
  static slugTaken(slug: Slug): CompanyManagementError {
    return new CompanyManagementError(
      `the slug ${slug.value} already belongs to a company`,
      "SlugAlreadyTakenError",
    );
  }

  /**
   * La compania no existe: no hay fila con ese id.
   *
   * Se nombra en vez de devolver `null` porque suspender o archivar algo que no esta no es un exito
   * silencioso, es un hecho que nunca ocurrio. No distingue "no esta" de "no es tuya": el core no
   * tiene todavia la guarda de autorizacion (T11), y quien llama es el host, que ya resolvio la
   * tenencia.
   */
  static notFound(companyId: CompanyId): CompanyManagementError {
    return new CompanyManagementError(
      `there is no company with the id ${companyId.value}`,
      "CompanyNotFoundError",
    );
  }
}

/**
 * Raiz de los errores de cambiar la compania activa de una sesion (S2).
 *
 * Hay un solo desenlace fallido, y es deliberado. Una membresia suspendida, una dada de baja, una que
 * nunca existio y una compania archivada responden **el mismo** error con el mismo mensaje: son todos
 * "esta compania no esta disponible para vos". Separarlos le contaria a quien prueba identificadores
 * que companias existen y en cual estuvo el usuario, sin darle al host nada que pueda hacer distinto
 * —en los cuatro casos la respuesta al portador es la misma (L21).
 *
 * El token de la sesion no se repite en ningun mensaje (AGENTS.md).
 */
export class ActiveCompanyError extends ApplicationError {
  static notAvailable(): ActiveCompanyError {
    return new ActiveCompanyError(
      "the user has no active membership in an active company with that id",
      "ActiveCompanyNotAvailableError",
    );
  }
}
