/**
 * Largo del nombre del rol. Es el limite de la forma, no una decision de negocio: la unicidad la
 * impone el indice `role(company_id, nombre_normalizado)` de D35.
 */
export const MAX_ROLE_NAME_LENGTH = 63;

/**
 * Los tres desenlaces del borrado de un rol (S16, D20): se puede borrar, es de sistema, o esta en
 * uso. Son dos negativas de la misma decision, no dos `if` del agregado.
 */
export type RoleDeletionVerdict = "deletable" | "system-role" | "in-use";

export class RoleRules {
  private constructor() {}

  /**
   * Veredicto del borrado (S16, D20). Un rol de sistema no se borra nunca, aunque no tenga miembros;
   * un rol propio con miembros pide reasignar primero.
   *
   * El agregado lanza el error que corresponde a cada veredicto: la decision de cual aplica se toma
   * aca una sola vez, en ese orden.
   */
  static deletionVerdict(isSystem: boolean, memberCount: number): RoleDeletionVerdict {
    if (isSystem) {
      return "system-role";
    }

    if (memberCount > 0) {
      return "in-use";
    }

    return "deletable";
  }
}
