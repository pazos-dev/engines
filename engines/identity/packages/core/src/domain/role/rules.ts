/**
 * Largo del nombre del rol. Es el limite de la forma, no una decision de negocio: la unicidad la
 * impone el indice `role(company_id, nombre_normalizado)` de D35.
 */
export const MAX_ROLE_NAME_LENGTH = 63;
