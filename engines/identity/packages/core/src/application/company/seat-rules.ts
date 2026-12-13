/**
 * Las decisiones del cupo, con nombre.
 *
 * Vive aparte de la lectura (`seat-usage`) porque el borde es la regla que se rompe: "igual al limite
 * no entra nadie" se lee mal cuando esta escrito como `>=` en medio de una funcion que ademas lee
 * puertos.
 */
export class SeatRules {
  private constructor() {}

  /**
   * Con `maxUsers = 3` y 3 ocupados no entra nadie: el borde es "igual al limite", no "mayor".
   * Un `maxUsers` de cero no es un caso especial, es el mismo borde.
   */
  static hasRoomForAnother(seats: {
    readonly occupied: number;
    readonly maxUsers: number;
  }): boolean {
    return seats.occupied < seats.maxUsers;
  }
}
