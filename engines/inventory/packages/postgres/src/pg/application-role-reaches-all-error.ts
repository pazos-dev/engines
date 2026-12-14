import { ApplicationError } from "@pazos-dev/inventory-core";

/**
 * La instancia acotada se armo con un rol que alcanza todas las filas: un superusuario o un rol con
 * `bypassrls`.
 *
 * `schema/08-row-level-security.sql` usa `force`, asi que el dueno de las tablas tambien esta sujeto a
 * las politicas: los dos unicos roles que las esquivan son el superusuario y el que declara
 * `bypassrls`, que es el de mantenimiento. Una instancia acotada armada con uno de esos pierde la
 * segunda capa **en silencio**: los filtros por empresa de cada consulta siguen funcionando, nada falla
 * y nada se ve raro hasta que una consulta olvida el filtro.
 *
 * Se comprueba en la primera transaccion acotada de la instancia y se corta antes de hacer trabajo.
 */
export class ApplicationRoleReachesAllError extends ApplicationError {
  constructor(
    message = "this engine is scoped to a company but its connection role reaches every row —a " +
      "superuser or a role with bypassrls—, so the row level policies do not apply: connect with a " +
      "role that neither owns the tables nor bypasses the policies, with select/insert/update/delete " +
      "on the inventory tables and usage on their sequences, or arm the engine with applicationRole: " +
      "'not-checked' where the policies are not expected to apply",
  ) {
    super(message, "ApplicationRoleReachesAllError");
  }
}
