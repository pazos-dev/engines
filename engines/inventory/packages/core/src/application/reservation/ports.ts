import type {
  Reservation,
  ReservationId,
  ReservationStatus,
} from "../../domain/reservation/index.js";
import type { StockPair } from "../stock/index.js";

/**
 * Que estados comprometen existencia.
 *
 * Por defecto las abiertas —`active` y `confirmed`—. Quien muestra disponible puede pedir tambien
 * las `expired`: una reserva vencida sigue apartando mercaderia hasta que alguien la libere, y hay
 * quien quiere ver el descuento. El instante no viaja aca porque el dominio no lee reloj: quien
 * barre las vencidas ya movio el estado.
 */
export interface ReservationReadOptions {
  readonly includeExpired?: boolean;
}

/**
 * Lectura de reservas, sin ninguna forma de escribir.
 *
 * `findActiveFor` lee varios pares articulo + almacen en una sola llamada porque el alta de una
 * reserva solo pregunta por lo que compromete su propio par, pero quien consume o quien calcula la
 * disponible de varios pares no paga un viaje por cada uno. `findByReference` es la lectura por la
 * referencia opaca que puso quien reservo, la unica forma de agrupar reservas que el core conoce.
 */
export interface ReservationReader {
  findById(id: ReservationId): Promise<Reservation | null>;

  /**
   * Las reservas **abiertas** de esos pares —`active` y `confirmed`—, de cualquier lote, ubicacion y
   * referencia, sin orden garantizado: las consumidas y las liberadas ya no comprometen existencia.
   * Con `includeExpired` entran tambien las vencidas.
   */
  findActiveFor(
    pairs: readonly StockPair[],
    options?: ReservationReadOptions,
  ): Promise<readonly Reservation[]>;

  /** Todas las reservas de esa referencia, en cualquier estado, sin orden garantizado. */
  findByReference(reference: string): Promise<readonly Reservation[]>;

  /**
   * Las reservas **activas** cuyo vencimiento ya llego a `now`, sin orden garantizado. Las
   * `confirmed` nunca entran: la confirmacion saca a la reserva del barrido.
   *
   * Es la lectura del barrido: `now` lo aporta quien llama porque el dominio no lee el reloj, y una
   * reserva sin vencimiento nunca entra —no vence—. No es `findActiveFor` con otra pregunta: esa
   * pregunta por pares y estados, esta por fecha, y lo que el barrido necesita es no recorrer la
   * tabla entera para descubrir que no hay nada que hacer.
   */
  findSweepable(now: Date): Promise<readonly Reservation[]>;
}

/** `idTaken` trae la guardada: el conflicto de identidad no es un error. */
export type ReservationInsertion =
  | { readonly status: "inserted" }
  | { readonly status: "idTaken"; readonly reservation: Reservation };

/**
 * Escritura sin lectura previa.
 *
 * `insert` no pisa: la reserva guardada es una decision que ya se tomo.
 *
 * `updateStatus` es condicional por estado destino: `confirmed` solo sale de `active`; `consumed` y
 * `released` salen de `active` o `confirmed`; `expired` sale solo de `active`. Responde `true` solo
 * si movio una fila desde un origen permitido; un id desconocido o un estado guardado que no es
 * origen valido responde `false`. `consumed` y `released` cierran con la cantidad restante en cero;
 * `expired` conserva lo que retenia.
 *
 * `consume` es una sola escritura condicional: resta unidades a la restante solo si la reserva esta
 * abierta y alcanza, y la pasa a `consumed` cuando la restante llega a cero. La cantidad tiene que
 * ser un entero positivo: una cantidad cero, negativa o fraccionaria no consume nada y responde
 * `false`. Responde `true` solo si actualizo una fila.
 *
 * `expireDue` es el barrido: una sola escritura condicional que pasa a `expired` toda activa cuya
 * fecha ya paso y responde sus ids. Nunca toca `confirmed`. La condicion de la transicion —activa y
 * vencida— vive en la propia escritura y no en una lectura previa, porque entre leer y escribir otra
 * transaccion puede consumir la reserva, y el barrido jamas pisa un estado terminal. La cantidad
 * restante no se reescribe: la vencida conserva lo que retenia.
 */
export interface ReservationWriter {
  insert(reservation: Reservation): Promise<ReservationInsertion>;
  updateStatus(id: ReservationId, status: ReservationStatus): Promise<boolean>;
  consume(id: ReservationId, quantity: number): Promise<boolean>;
  expireDue(now: Date): Promise<readonly ReservationId[]>;
}
