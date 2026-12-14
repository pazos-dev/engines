import type {
  Movement,
  MovementAllocationEntry,
  StockEffect,
} from "../../domain/movement/index.js";
import { StockError, type Stock } from "../../domain/stock/index.js";
import type { ArticleId } from "../../domain/shared/index.js";
import { Quantity } from "../../domain/shared/value-objects/quantity.js";
import { lotIdentity } from "../stock/identity.js";
import { compareNullFirst } from "../stock/lot-availability.js";
import type { LotArrivalKey } from "../stock/ports.js";
import type { MovementDependencies } from "./ports.js";

/**
 * El orden del reparto: el lote que entro primero va primero y, dentro del mismo lote, la ubicacion
 * por id.
 *
 * El orden es del historial y no de la fecha del negocio, porque `occurredAt` puede llegar desordenada
 * y lo que existio es el orden en que los hechos se aceptaron. Un lote que el historial no tiene va
 * despues de todos los que si —no puede probar que sea mas viejo— con el id como desempate, asi dos
 * corridas reparten igual. La ubicacion es lo unico que desempata dentro de un lote: el motor no tiene
 * preferencia por ninguna, asi que se ordena y se documenta (D4).
 */
function compareByIdentity(
  arrivals: ReadonlyMap<string, number>,
): (left: Stock, right: Stock) => number {
  return (left, right) => {
    const leftSeq = arrivals.get(lotIdentity(left.articleId, left.warehouseId, left.lotId));
    const rightSeq = arrivals.get(lotIdentity(right.articleId, right.warehouseId, right.lotId));

    if (leftSeq !== undefined && rightSeq !== undefined && leftSeq !== rightSeq) {
      return leftSeq - rightSeq;
    }

    if (leftSeq !== undefined && rightSeq === undefined) {
      return -1;
    }

    if (rightSeq !== undefined && leftSeq === undefined) {
      return 1;
    }

    return (
      compareNullFirst(left.lotId?.value ?? null, right.lotId?.value ?? null) ||
      compareNullFirst(left.locationId?.value ?? null, right.locationId?.value ?? null)
    );
  };
}

/**
 * Las identidades que este reparto puede tocar: las del par que salen, con existencia fisica.
 *
 * La existencia vacia se salta (S4): el reparto sigue la fisica guardada y no el maestro de lotes.
 * «Cerrado» es una compuerta para lo que se declara, no un filtro de lo que ya esta; una salida que no
 * nombra lote no pregunta por ningun lote. Si el efecto declara ubicacion, el reparto se limita a ella.
 */
function candidatesOf(stocks: readonly Stock[], effect: StockEffect): readonly Stock[] {
  return stocks.filter(
    (stock) =>
      stock.warehouseId.equals(effect.warehouseId) &&
      stock.quantity.value > 0 &&
      (effect.locationId === null ||
        (stock.locationId !== null && stock.locationId.equals(effect.locationId))),
  );
}

/** El primer ingreso de cada lote del reparto, preguntado una sola vez y sin ubicacion en la clave. */
function arrivalKeys(
  articleId: ArticleId,
  effect: StockEffect,
  stocks: readonly Stock[],
): readonly LotArrivalKey[] {
  const keys = new Map<string, LotArrivalKey>();

  for (const stock of stocks) {
    const key: LotArrivalKey = {
      articleId,
      warehouseId: effect.warehouseId,
      lotId: stock.lotId,
    };

    keys.set(lotIdentity(key.articleId, key.warehouseId, key.lotId), key);
  }

  return [...keys.values()];
}

/**
 * Reparte la cantidad de una salida entre las identidades del par, por primera entrada del lote y por
 * ubicacion dentro del lote (S1).
 *
 * Es fisico (S4) y no consulta el maestro de lotes: toma de cada identidad hasta lo que tiene guardado.
 * La disponible del par ya se comprobo antes, asi que aca no hay una segunda comprobacion de cantidad
 * salvo la que impone el reparto: con ubicacion declarada el alcance puede ser menor que el par, y
 * entonces lo que sobra es la misma falta de existencia que recibe hoy una salida que nombra un lote sin
 * unidades. El error es del dominio y no de este modulo, para que quien lo atrapa no aprenda una clase
 * nueva.
 *
 * No escribe: devuelve la asignacion para que el caso de uso la persista junto al hecho y la aplique.
 */
export async function allocateOutbound(
  deps: MovementDependencies,
  movement: Movement,
  effect: StockEffect,
  stocks: readonly Stock[],
): Promise<readonly MovementAllocationEntry[]> {
  const candidates = candidatesOf(stocks, effect);
  const arrivals =
    candidates.length === 0
      ? new Map<string, number>()
      : await deps.arrivals.firstEntryOrder(arrivalKeys(movement.articleId, effect, candidates));

  const allocation: MovementAllocationEntry[] = [];
  let remaining = movement.quantity.value;

  for (const stock of [...candidates].toSorted(compareByIdentity(arrivals))) {
    if (remaining === 0) {
      break;
    }

    const taken = Math.min(stock.quantity.value, remaining);
    allocation.push({
      direction: "out",
      lotId: stock.lotId,
      locationId: stock.locationId,
      quantity: new Quantity(taken),
    });
    remaining -= taken;
  }

  if (remaining > 0) {
    throw StockError.insufficientStock(
      movement.quantity.value - remaining,
      movement.quantity.value,
    );
  }

  return Object.freeze(allocation);
}
