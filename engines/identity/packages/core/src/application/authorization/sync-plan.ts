/**
 * El estado de una clave en la tabla `permission` (D28, D42).
 *
 * `active` concede si un rol la tiene y la compania no la desactivo. `retired` es una clave que el
 * host dejo de registrar: sus asignaciones se conservan —no se borra nada (D21)— pero no conceden
 * nada y no se puede volver a asignar.
 */
export type PermissionStatus = "active" | "retired";

/**
 * Una fila de `permission` tal como la persistencia la tiene hoy.
 *
 * Es la entrada de la planificacion de la sincronizacion (D28) y tiene que traer lo minimo para
 * decidir: la clave, su estado, su `disableable` vigente y la clave que reemplazo, si reemplazo
 * alguna. `disableable` y `status` son obligatorios: una fila que no los trae no se puede clasificar,
 * y planificar contra una fila adivinada es peor que fallar.
 */
export interface StoredPermissionRow {
  readonly key: string;
  readonly status: PermissionStatus;
  readonly disableable: boolean;
  readonly replaces?: string;
}

/** Una clave registrada que la tabla todavia no tiene. */
export interface PermissionInsertion {
  readonly key: string;
  readonly disableable: boolean;
  /** La clave retirada a la que esta reemplaza, si el catalogo lo declaro (D28). */
  readonly replaces?: string;
}

/**
 * Una fila que ya existe y no dice lo que el catalogo dice: cambio `disableable`, cambio la clave que
 * reemplaza, o la clave volvio al catalogo despues de haber sido retirada (D42).
 *
 * El estado destino es siempre `active`: el catalogo registra claves vigentes, y una clave retirada
 * no se registra (D28). Se nombra igual para que la fila quede descrita sin ambiguedad.
 */
export interface PermissionUpdate {
  readonly key: string;
  readonly status: "active";
  readonly disableable: boolean;
  readonly replaces?: string;
}

/**
 * La migracion de asignaciones de un renombre (D28): `role_permission` deja de apuntar a `from` y
 * apunta a `to`, en la misma transaccion que el resto de la sincronizacion (T14).
 */
export interface PermissionReassignment {
  readonly from: string;
  readonly to: string;
}

/**
 * Lo que hay que cambiar para que la tabla `permission` diga lo que el catalogo registra.
 *
 * Es un plan y **nada mas**: ningun `INSERT`, ningun `UPDATE`, ninguna transaccion. El SQL y la
 * transaccion son de T14, y tenerlos separados es lo que permite probar la decision sin una base.
 *
 * `retire` no es `delete` (D21): la clave queda marcada, sus asignaciones se conservan y deja de
 * conceder. `reassign` se emite en cada corrida mientras la clave retirada siga en la tabla, porque
 * es una migracion idempotente y un arranque que fallo a mitad de camino tiene que poder reintentarla
 * (D42).
 */
export interface PermissionSyncPlan {
  readonly insert: readonly PermissionInsertion[];
  readonly update: readonly PermissionUpdate[];
  readonly retire: readonly string[];
  readonly reassign: readonly PermissionReassignment[];
}
