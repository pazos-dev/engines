import type {
  CompanyId,
  CompanyPermissionRepository,
  PermissionKey,
} from "@pazos-dev/identity-core";

import type { PgDatabase } from "../pg/index.js";

/**
 * Los permisos que una compania desactivo, contra `company_disabled_permission` (S17, D21, D35).
 *
 * Desactivar **no borra**: agrega una fila, y habilitar la quita, asi que la asignacion que un rol tenia
 * sobre la clave sigue intacta y vuelve a conceder sin perder nada. La clave foranea contra `permission`
 * impide inventar una clave que el catalogo no registro; el adaptador no la valida dos veces.
 *
 * Las dos escrituras son idempotentes por el unico `(company_id, permission_key)`: desactivar dos veces es
 * la misma fila y habilitar lo que no estaba desactivado no es un error, que es lo que hace que un
 * reintento del borde no cambie el resultado.
 *
 * `disabled_by_user_id` queda **sin escribir**: ningun puerto de esta mitad recibe al actor, y el
 * adaptador no inventa uno. La columna admite nulo y la fila sigue diciendo lo que importa —que la clave
 * esta desactivada—; cuando un caso de uso pase el actor, se escribe.
 */
export class PgCompanyPermissionRepository implements CompanyPermissionRepository {
  readonly #database: PgDatabase;

  constructor(database: PgDatabase) {
    this.#database = database;
  }

  async listDisabled(companyId: CompanyId): Promise<readonly string[]> {
    const { rows } = await this.#database.query<{ permission_key: string }>(
      `select permission_key from company_disabled_permission
       where company_id = $1
       order by permission_key`,
      [companyId.value],
    );

    return rows.map((row) => row.permission_key);
  }

  async disable(companyId: CompanyId, permissionKey: PermissionKey): Promise<void> {
    await this.#database.query(
      `insert into company_disabled_permission (company_id, permission_key)
       values ($1, $2)
       on conflict (company_id, permission_key) do nothing`,
      [companyId.value, permissionKey.value],
    );
  }

  async enable(companyId: CompanyId, permissionKey: PermissionKey): Promise<void> {
    await this.#database.query(
      "delete from company_disabled_permission where company_id = $1 and permission_key = $2",
      [companyId.value, permissionKey.value],
    );
  }
}
