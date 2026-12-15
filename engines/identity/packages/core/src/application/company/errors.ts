import type { CompanyId, RoleId, Slug, UserId } from "../../domain/shared/index.js";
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

  /**
   * La compania existe pero no esta activa: suspendida o archivada (S3, S8, A4).
   *
   * Una compania inactiva no es un lugar donde operar; se distingue de `InactiveCompanyError` del
   * contexto de sesion para que el host sepa que la mutacion se nego en el caso de uso, no al validar
   * el request.
   */
  static companyNotActive(companyId: CompanyId, status: string): CompanyManagementError {
    return new CompanyManagementError(
      `company ${companyId.value} is not active: ${status}`,
      "CompanyNotActiveError",
    );
  }

  /**
   * El usuario que se quiere dejar como primer owner no existe.
   *
   * El alta no puede crear una compania sin propietario (S1): el usuario es del host y la base no
   * puede suplirlo, asi que se rechaza antes de escribir una sola fila.
   */
  static ownerNotFound(userId: UserId): CompanyManagementError {
    return new CompanyManagementError(
      `the owner user ${userId.value} does not exist`,
      "OwnerUserNotFoundError",
    );
  }

  /**
   * El usuario que se quiere dejar como primer owner esta suspendido o dado de baja (S1).
   *
   * Una compania sin propietario activo no tiene gobierno; el estado se nombra porque quien llama
   * ya conoce el id del usuario.
   */
  static ownerNotActive(userId: UserId, status: string): CompanyManagementError {
    return new CompanyManagementError(
      `the owner user ${userId.value} is not active: ${status}`,
      "OwnerUserNotActiveError",
    );
  }

  /**
   * La plantilla inicial no marca exactamente un rol owner.
   *
   * Ninguno dejaria a la compania sin el rol que sostiene el ownership (D22); mas de uno haria
   * ambiguo cual es ese rol. La cuenta viaja en el mensaje porque es la entrada que el host controla.
   */
  static invalidOwnerRoleTemplate(ownerRoles: number): CompanyManagementError {
    return new CompanyManagementError(
      `the initial role template must mark exactly one owner role and marked ${ownerRoles}`,
      "InvalidOwnerRoleTemplateError",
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

/**
 * Raiz de los errores de las mutaciones de membresia (T10, segunda mitad).
 *
 * Cada desenlace tiene nombre propio porque el host tiene que poder responder distinto: un cupo lleno
 * se resuelve ampliando el plan, un miembro que ya esta se resuelve mirando la compania. Los
 * invariantes del owner **no** se reescriben aca: salen con `OwnershipError`, que es el error del
 * dominio y el que dice cual regla se rompio (D22, D8).
 *
 * Ningun mensaje lleva un secreto: ni un token, ni un hash (AGENTS.md). Los ids y el numero del cupo
 * si aparecen, porque son datos que el host ya tiene.
 */
export class MembershipManagementError extends ApplicationError {
  /**
   * La compania ya ocupa todos los asientos de su cupo (S10, S15, D16, D19, D26).
   *
   * El mensaje dice **el limite** y nada mas. El plan —su clave, su estado de suscripcion, el
   * proveedor de pagos— es del host (D5, D18): el motor conoce un numero y nombra ese numero, no el
   * acuerdo comercial del que salio.
   */
  static seatLimitReached(maxUsers: number): MembershipManagementError {
    return new MembershipManagementError(
      `the company has no free seats: the limit is ${maxUsers} users`,
      "SeatLimitReachedError",
    );
  }

  /**
   * El usuario ya tiene una membresia en esa compania.
   *
   * No distingue estados: el unico `membership(company_id, user_id)` de D35 tampoco, y la fila de una
   * baja sigue existiendo (el historial de membresias se conserva, D41). Insertar otra violaria la
   * clave unica, asi que se rechaza antes de escribir. Volver a dar de alta a alguien que se fue es
   * reactivar su membresia, no crear una segunda.
   */
  static alreadyMember(companyId: CompanyId, userId: UserId): MembershipManagementError {
    return new MembershipManagementError(
      `user ${userId.value} already has a membership in company ${companyId.value}`,
      "MembershipAlreadyExistsError",
    );
  }

  /**
   * Uno de los roles pedidos no esta en la compania (S17, D35).
   *
   * Un rol de otro inquilino con el mismo id tampoco existe para esta compania: el mensaje nombra
   * compania y rol, y no revela si la fila vive en otro lado (L15).
   */
  static roleNotFound(companyId: CompanyId, roleId: RoleId): MembershipManagementError {
    return new MembershipManagementError(
      `company ${companyId.value} has no role with the id ${roleId.value}`,
      "RoleNotFoundError",
    );
  }
}
