import type { Membership } from "../../domain/membership/index.js";
import type { User } from "../../domain/user/index.js";
import type { UserInsertion } from "../identity/index.js";

/**
 * Las decisiones de la aceptacion de una invitacion, con nombre (L27).
 *
 * Son las tres ramas de D40 —el correo se resuelve al aceptar, no al invitar— y viven aca para que el
 * caso de uso se lea como una secuencia de hechos y no como una cadena de condiciones.
 */
export class InvitationAcceptanceRules {
  private constructor() {}

  /**
   * D40: sin usuario para ese correo, la aceptacion crea uno **sin verificar** y emite su desafio de
   * verificacion (D31). Si el correo ya tiene dueno, no se crea nada: la invitacion agrega una
   * membresia a la persona que ya existe.
   */
  static createsUnverifiedUser(known: User | null): known is null {
    return known === null;
  }

  /**
   * D35/D41: una membresia que ya existe en la compania —activa, suspendida o dada de baja— cierra el
   * camino. El unico `membership(company_id, user_id)` no distingue estados y la fila de una baja se
   * conserva, asi que insertar otra violaria la clave. Volver a dar de alta a alguien que se fue es
   * reactivar su membresia, no aceptar una invitacion.
   */
  static refusesExistingMembership(known: Membership | null): boolean {
    return known !== null;
  }

  /**
   * D35: dos aceptaciones simultaneas del mismo correo chocan contra `user(email_normalizado)`; la
   * fila que gano es la que vale, y la que perdio sigue con el mismo usuario en vez de inventar un
   * segundo. El unico de la base es el que decide, no la consulta previa.
   */
  static resolvesToExistingUser(
    insertion: UserInsertion,
  ): insertion is { readonly status: "emailTaken"; readonly user: User } {
    return insertion.status === "emailTaken";
  }
}
