import { Quantity } from "../../domain/shared/value-objects/quantity.js";

/**
 * Suma de cantidades de lo ya leido: el listado entero, un par o lo comprometido se cuentan igual.
 *
 * `from` deja seguir sumando sobre un total previo, que es como el registro agrupa por par sin
 * recorrer dos veces la misma lectura. No lee nada: quien suma decide cuantas lecturas hace.
 */
export function totalQuantity(
  entries: readonly { readonly quantity: Quantity }[],
  from: Quantity = new Quantity(0),
): Quantity {
  return entries.reduce((total, entry) => total.add(entry.quantity), from);
}

/**
 * Suma de lo que las reservas abiertas todavia retienen: la restante de cada una, no la original.
 *
 * Un consumo parcial deja la reserva abierta con menos cantidad, asi que contar la reservada
 * original comprometeria existencia que ya salio.
 */
export function totalRemainingQuantity(
  entries: readonly { readonly remainingQuantity: Quantity }[],
  from: Quantity = new Quantity(0),
): Quantity {
  return entries.reduce((total, entry) => total.add(entry.remainingQuantity), from);
}
