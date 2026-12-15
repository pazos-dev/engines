/**
 * Una entrada del catalogo que el host registra al construir el motor (D28).
 *
 * `key` es texto opaco: el motor no conoce ninguna clave de negocio, ni siquiera las de identidad.
 * `disableable` ausente vale `true`, porque una compania puede ocultar una funcion de su propio
 * catalogo (S17); solo un `false` explicito protege una clave que la compania necesita para poder
 * revertir sus propias decisiones (D21). `replaces` nombra la clave retirada a la que esta entrada
 * reemplaza; sus asignaciones se migran en el adaptador (T14), no aca.
 */
export interface PermissionDefinition {
  readonly key: string;
  readonly disableable?: boolean;
  readonly replaces?: string;
}
