import { ApplicationError } from "@pazos-dev/inventory-core";

/**
 * La reconstruccion global se apoya en una conexion que las politicas de la base no alcanzan: un rol
 * con `bypassrls`.
 *
 * Con `force` el dueno de las tablas tambien queda sujeto a las politicas, asi que ya no alcanza con
 * ser el dueno: el mantenimiento necesita el atributo explicito (D5). Con una conexion sujeta a RLS y
 * sin empresa, la enumeracion de empresas devuelve cero filas y la reconstruccion no haria nada —sin
 * error y sin dejar rastro—, que es indistinguible de una base vacia. Por eso se corta antes y con un
 * error propio.
 */
export class MaintenanceConnectionRequiredError extends ApplicationError {
  constructor(
    message = "the global rebuild needs a connection the row level policies do not reach —a role " +
      "with bypassrls; with force the table owner does not escape them either—: with this one the " +
      "enumeration sees no company and the rebuild would do nothing, in silence",
  ) {
    super(message, "MaintenanceConnectionRequiredError");
  }
}
