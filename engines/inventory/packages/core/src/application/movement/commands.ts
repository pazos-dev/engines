import {
  Movement,
  MovementError,
  type CreateMovementDto,
  type MovementAllocationEntry,
} from "../../domain/movement/index.js";
import { MovementRules } from "../../domain/movement/rules.js";
import type { Reservation } from "../../domain/reservation/index.js";
import type { ArticleId } from "../../domain/shared/index.js";
import { Quantity } from "../../domain/shared/value-objects/quantity.js";
import { Stock, type LotId } from "../../domain/stock/index.js";
import { StockRules } from "../../domain/stock/rules.js";
import type { WarehouseId } from "../../domain/warehouse/index.js";
import {
  InsufficientAvailableStockError,
  ReservationConsumptionConflictError,
  ReservationSelectionAmbiguousError,
  ReservationTargetNotOpenError,
} from "../reservation/index.js";
import type { StockMinimumKey, StockPair } from "../stock/index.js";
import { pairIdentity, stockIdentity } from "../stock/index.js";
import { availableLevel } from "../stock/levels.js";
import { allocateOutbound } from "./allocation.js";
import type { ArticleDescription, MovementDependencies, StockAlert } from "./ports.js";

/** Registrar dos veces el mismo hecho no aplica el efecto dos veces: el estado lo dice. */
export type MovementRegistration =
  | {
      readonly status: "recorded";
      readonly movement: Movement;
      readonly stocks: readonly Stock[];
      readonly alerts: readonly StockAlert[];
    }
  | { readonly status: "alreadyRecorded"; readonly movement: Movement };

/** Pares que el movimiento toca, sin repetir: un traslado entre lotes de un almacen toca uno solo. */
function affectedPairs(movement: Movement): readonly StockMinimumKey[] {
  const pairs = new Map<string, StockMinimumKey>();

  for (const effect of movement.effects) {
    pairs.set(pairIdentity(movement.articleId, effect.warehouseId), {
      articleId: movement.articleId,
      warehouseId: effect.warehouseId,
    });
  }

  return [...pairs.values()];
}

/**
 * Totales por par de algo con cantidad —existencias o reservas—: el minimo no distingue ni lote ni
 * referencia.
 */
function pairTotals<T extends { readonly articleId: ArticleId; readonly warehouseId: WarehouseId }>(
  entries: readonly T[],
  amountOf: (entry: T) => Quantity,
): Map<string, Quantity> {
  const totals = new Map<string, Quantity>();

  for (const entry of entries) {
    const key = pairIdentity(entry.articleId, entry.warehouseId);
    const total = totals.get(key) ?? new Quantity(0);

    totals.set(key, total.add(amountOf(entry)));
  }

  return totals;
}

/**
 * Lo que las reservas abiertas retienen despues del movimiento: su restante antes del hecho menos lo
 * que el consumo se lleva. El consumo solo toca la reserva del par de salida.
 */
function reservedAfterMovement(
  active: readonly Reservation[],
  consumed: Reservation | null,
  consumedQuantity: number,
): ReadonlyMap<string, Quantity> {
  const totals = pairTotals(active, (reservation) => reservation.remainingQuantity);

  if (consumed === null) {
    return totals;
  }

  const key = pairIdentity(consumed.articleId, consumed.warehouseId);
  const held = totals.get(key) ?? new Quantity(0);

  totals.set(key, held.subtract(new Quantity(consumedQuantity)));

  return totals;
}

/**
 * El unico efecto de salida del movimiento: una salida lo tiene y un traslado solo en el origen.
 *
 * Es el lado que compromete existencia, asi que es el unico que se compara con la disponible y el
 * unico cuyo par puede consumir la reserva de la referencia. Una entrada no tiene ninguno.
 */
function outboundPair(movement: Movement): StockPair | null {
  const outbound = movement.effects.find((effect) => effect.direction === "out");

  if (outbound === undefined) {
    return null;
  }

  return { articleId: movement.articleId, warehouseId: outbound.warehouseId };
}

/**
 * La reserva abierta que este hecho consume: la de su referencia en el par que sale, o la que el
 * hecho nombra por id.
 *
 * Se busca entre las activas ya leidas y no por `findByReference`, porque la reserva solo cuenta si
 * es de ese par: una reserva con la misma referencia en otro almacen es de otra orden. La reserva
 * es del par y no del lote, asi que cubre el lote que el movimiento haya declarado. Un id explicito
 * tiene que ser exactamente una candidata abierta; sin id, varias candidatas son ambiguas y el
 * hecho tiene que decir cual, nunca elegir la primera en silencio.
 */
function reservationToConsume(
  movement: Movement,
  pair: StockPair | null,
  active: readonly Reservation[],
): Reservation | null {
  const reference = movement.reference;
  const declared = movement.reservationId;

  if (declared !== null) {
    if (reference === null || pair === null) {
      throw ReservationTargetNotOpenError.notOpen(declared);
    }

    const target = active.find(
      (reservation) =>
        reservation.id.equals(declared) &&
        reservation.reference === reference &&
        reservation.articleId.equals(pair.articleId) &&
        reservation.warehouseId.equals(pair.warehouseId),
    );

    if (target === undefined) {
      throw ReservationTargetNotOpenError.notOpen(declared);
    }

    return target;
  }

  if (reference === null || pair === null) {
    return null;
  }

  const candidates = active.filter(
    (reservation) =>
      reservation.reference === reference &&
      reservation.articleId.equals(pair.articleId) &&
      reservation.warehouseId.equals(pair.warehouseId),
  );

  if (candidates.length > 1) {
    throw ReservationSelectionAmbiguousError.ambiguous(reference, pair, candidates.length);
  }

  return candidates[0] ?? null;
}

/**
 * La disponible del par para este hecho: la fisica menos las reservas activas que el hecho no
 * consume.
 *
 * La reserva propia no resta porque deja de estar activa en la misma transaccion, y por eso una
 * venta con su reserva entra aunque otras ordenes hayan comprometido el resto del par. La resta es
 * cruda, sin recortar: un par sobre-reservado rechaza todo lo que se le pida, como en el alta de una
 * reserva.
 */
function pairAvailable(
  pair: StockPair,
  physical: ReadonlyMap<string, Quantity>,
  reserved: ReadonlyMap<string, Quantity>,
): number {
  const key = pairIdentity(pair.articleId, pair.warehouseId);
  const committed = reserved.get(key)?.value ?? 0;

  return (physical.get(key)?.value ?? 0) - committed;
}

/**
 * Avisos de stock de los pares que el movimiento toco, con una sola lectura de existencias.
 *
 * Se calcula despues de escribir porque dentro de la transaccion la lectura devuelve lo que el
 * movimiento dejo: asi el total del par sale del guardado y no hay que recomponerlo aca. Las reservas
 * no se vuelven a pedir: entre la lectura del registro y este punto lo unico que cambio es la reserva
 * que el hecho consumio, asi que la foto de despues es la de antes menos esa. La comparacion es
 * contra la disponible —fisico menos reservado—, asi un par lleno de existencia comprometida igual se
 * repone. Un par sin minimo no avisa por umbral, y estar justo en el minimo tampoco.
 *
 * Un par con disponible cero avisa como `outOfStock` aunque no tenga minimo —sin stock es un hecho y
 * no un umbral— y el cero gana sobre el umbral: es el mismo par y dos avisos dirian lo mismo dos
 * veces. Pero el cero solo se mira en los pares de los que el hecho SACO (`outKeys`): una entrada o
 * el destino de un traslado reciben y no pueden quedar sin stock por este hecho, asi que su aviso es
 * el umbral y nunca el cero. `pairs` son los pares a calcular: todos los tocados cuando el movimiento
 * tiene una salida; una entrada solo mira los que tienen minimo, y sin minimos tampoco paga la
 * lectura.
 */
async function stockAlerts(
  deps: MovementDependencies,
  pairs: readonly StockPair[],
  outKeys: ReadonlySet<string>,
  thresholds: ReadonlyMap<string, Quantity>,
  reserved: ReadonlyMap<string, Quantity>,
): Promise<readonly StockAlert[]> {
  if (pairs.length === 0) {
    return [];
  }

  // Lee lo que `saveMany` acaba de escribir, no la lectura de antes repetida.
  const physical = pairTotals(await deps.stocks.findByPairs(pairs), (stock) => stock.quantity);
  // Lo reservado es la lectura de antes menos la cantidad consumida por el hecho: una reserva que
  // otra transaccion commitee en el medio no entra en este aviso. El aviso es informativo y la
  // ventana es la misma que tenia la segunda lectura que esto reemplaza, asi que se prefiere el viaje
  // menos a una foto que igual no puede ser exacta bajo el aislamiento por defecto.
  const alerts: StockAlert[] = [];

  for (const pair of pairs) {
    const key = pairIdentity(pair.articleId, pair.warehouseId);
    const available = availableLevel(
      physical.get(key) ?? new Quantity(0),
      reserved.get(key) ?? new Quantity(0),
    );
    const minimum = thresholds.get(key) ?? null;

    if (available.value === 0 && outKeys.has(key)) {
      alerts.push({
        kind: "outOfStock",
        articleId: pair.articleId,
        warehouseId: pair.warehouseId,
        available,
        minimum,
      });
      continue;
    }

    if (minimum !== null && StockRules.isBelowMinimum(available, minimum)) {
      alerts.push({
        kind: "belowMinimum",
        articleId: pair.articleId,
        warehouseId: pair.warehouseId,
        available,
        minimum,
      });
    }
  }

  return alerts;
}

/**
 * Cada efecto que declara ubicacion tiene que apuntar a una ubicacion de su propio almacen.
 *
 * Lo pregunta quien registra el hecho y no el dominio: la ubicacion es un dato de otro modulo y el
 * dominio no tiene repositorios. Se hace antes de abrir la transaccion por la misma razon que el
 * catalogo: una tabla ajena no puede retener el lock del movimiento insertado.
 */
async function assertLocations(deps: MovementDependencies, movement: Movement): Promise<void> {
  for (const effect of movement.effects) {
    const locationId = effect.locationId;

    if (locationId === null) {
      continue;
    }

    if (!(await deps.locations.existsIn(effect.warehouseId, locationId))) {
      throw MovementError.locationNotInWarehouse(locationId.value, effect.warehouseId.value);
    }
  }
}

/**
 * Cada lote que el movimiento nombra tiene que existir, ser del articulo del hecho y estar abierto; y
 * una entrada solo puede recibir el lote en el almacen donde nacio.
 *
 * Lo pregunta quien registra el hecho y no el dominio, por la misma razon que el catalogo de
 * articulos: el maestro del lote es de otro modulo y el dominio no tiene repositorios. Va adentro de
 * la transaccion y despues del insert, asi el reintento —que el insert resuelve como
 * `alreadyRecorded`— no vuelve a preguntar por un lote que quiza ya no este disponible; y va antes
 * del bloqueo por par, porque un lote que no sirve no tiene por que serializar contra otro registro.
 *
 * Un lote repetido en los dos efectos de un traslado es un solo lote: se pregunta una vez por cada
 * `lotId` distinto.
 */
async function assertLots(deps: MovementDependencies, movement: Movement): Promise<void> {
  const asked = new Map<string, LotId>();

  for (const effect of movement.effects) {
    if (effect.lotId !== null) {
      asked.set(effect.lotId.value, effect.lotId);
    }
  }

  for (const lotId of asked.values()) {
    const facts = await deps.lots.describe(lotId);

    if (facts === null) {
      throw MovementError.unknownLot(lotId.value);
    }

    if (!facts.articleId.equals(movement.articleId)) {
      throw MovementError.lotArticleMismatch(
        lotId.value,
        facts.articleId.value,
        movement.articleId.value,
      );
    }

    if (facts.closedAt !== null) {
      throw MovementError.lotClosed(lotId.value);
    }

    // Solo la entrada: el traslado mueve el lote entre almacenes y es justamente lo que hace.
    if (
      movement.kind === "inbound" &&
      movement.destination !== null &&
      !facts.warehouseId.equals(movement.destination)
    ) {
      throw MovementError.lotNotInWarehouse(
        lotId.value,
        facts.warehouseId.value,
        movement.destination.value,
      );
    }
  }
}

/**
 * La asignacion por defecto de la salida: solo cuando el hecho no declaro lote y el articulo se sigue
 * por lote.
 *
 * Un lote explicito gana (S2) y se aplica como se declaro, sin repartir. Un articulo sin lotes no cambia
 * nada (S8): su existencia sin lote se toca como siempre, asi que tampoco se reparte.
 */
function allocationOf(
  deps: MovementDependencies,
  movement: Movement,
  article: ArticleDescription,
  stocks: readonly Stock[],
): Promise<readonly MovementAllocationEntry[]> | null {
  const outbound = movement.effects.find((effect) => effect.direction === "out");

  if (article.lotPolicy !== "required" || outbound === undefined || outbound.lotId !== null) {
    return null;
  }

  return allocateOutbound(deps, movement, outbound, stocks);
}

export class MovementCommands {
  private constructor() {}

  /** Registra el hecho y aplica su efecto: todo o nada, y la repeticion la resuelve el adaptador. */
  static async register(
    deps: MovementDependencies,
    dto: CreateMovementDto,
  ): Promise<MovementRegistration> {
    const movement = new Movement(dto);

    // Afuera de la transaccion: el catalogo es otro proyecto, y una caida suya no puede retener el lock del insert.
    const article = await deps.articles.describe(movement.articleId);

    if (!article.exists) {
      throw MovementError.unknownArticle();
    }

    MovementRules.assertLotPolicy(movement.effects, article.lotPolicy);
    await assertLocations(deps, movement);

    const registration = await deps.unitOfWork.run<MovementRegistration>(async () => {
      const insertion = await deps.movements.insert(movement);
      if (insertion.status === "alreadyRecorded") {
        return { status: "alreadyRecorded", movement: insertion.movement };
      }

      // El hecho ya esta insertado y los lotes se validan antes de serializar el par: un lote que no
      // sirve no necesita el bloqueo, y el reintento ya salio por arriba sin volver a preguntar.
      await assertLots(deps, movement);

      const pairs = affectedPairs(movement);
      const outbound = outboundPair(movement);

      // El hecho primero y la existencia despues: es el orden de la ventana de reconstruccion
      // (`lock table movement, stock`), y al reves los dos caminos se cruzarian. Con el par bloqueado,
      // la lectura de abajo y el `saveMany` que sale de ella son un solo paso frente a otro registro.
      await deps.stocks.lockByPairs(pairs);

      // Una sola lectura por par cubre las dos cosas que el registro necesita: la existencia de cada
      // identidad que el efecto toca y el total fisico del par contra el que se mide la disponible.
      // Leerla por identidad con `findMany` seria un viaje mas para el mismo dato.
      const pairStocks = await deps.stocks.findByPairs(pairs);
      // Los minimos se leen antes de escribir para saber si el aviso necesita las reservas: una
      // entrada sin minimo no compite con ninguna, asi que pedirlas seria un viaje que no cambia una
      // decision.
      const thresholds = new Map<string, Quantity>();

      for (const found of await deps.minimums.findMany(pairs)) {
        if (found.minimum !== null) {
          thresholds.set(pairIdentity(found.articleId, found.warehouseId), found.minimum);
        }
      }

      // Las activas de esos pares, de una vez: la de la referencia es la que este hecho consume y
      // las demas son lo que la salida no puede tocar. El aviso de abajo deriva de esta lectura y no
      // la repite, porque el consumo es lo unico que el registro cambia en reservas.
      const active =
        outbound === null && thresholds.size === 0
          ? []
          : await deps.reservations.findActiveFor(pairs);
      const current = new Map(
        pairStocks.map((stock) => [stockIdentity(stock.articleId, stock), stock] as const),
      );
      const consumed = reservationToConsume(movement, outbound, active);
      const physical = pairTotals(pairStocks, (stock) => stock.quantity);

      // Todo lo que puede rechazar el hecho se decide antes de escribir: ni la existencia ni el
      // estado de la reserva se tocan si la disponible no alcanza.
      if (
        outbound !== null &&
        consumed !== null &&
        consumed.remainingQuantity.value < movement.quantity.value
      ) {
        // La reserva de la referencia no cubre el hecho: lo disponible para esta salida es lo que
        // esa reserva todavia retiene, no lo que quede en el resto del par.
        throw InsufficientAvailableStockError.exceeds(
          outbound,
          consumed.remainingQuantity.value,
          movement.quantity.value,
        );
      }

      const reserved = reservedAfterMovement(active, consumed, movement.quantity.value);

      if (outbound !== null) {
        const available = pairAvailable(outbound, physical, reserved);

        if (movement.quantity.value > available) {
          throw InsufficientAvailableStockError.exceeds(
            outbound,
            available,
            movement.quantity.value,
          );
        }
      }

      // El reparto va despues de la disponible y antes de aplicar: lo que puede rechazar el hecho ya se
      // decidio, y la asignacion todavia no toco ni la existencia ni el historial. Con el par bloqueado y
      // leido, el orden de llegada y las identidades se resuelven una sola vez; el reintento ya salio por
      // arriba, asi que un mismo id no se reparte dos veces.
      const allocation = allocationOf(deps, movement, article, pairStocks);
      const recorded = allocation === null ? movement : movement.withAllocation(await allocation);

      if (recorded !== movement) {
        await deps.movements.insertAllocation(recorded);
      }

      if (consumed !== null) {
        const consumedNow = await deps.reservationWriter.consume(
          consumed.id,
          movement.quantity.value,
        );

        if (!consumedNow) {
          throw ReservationConsumptionConflictError.lostRace(consumed.id, movement.quantity.value);
        }
      }

      // Dos aplicaciones pueden tocar la misma identidad —un traslado del mismo almacen cuyo reparto
      // alcanza el lote y la ubicacion que el destino declara—: cada una parte de la fila que dejo la
      // anterior y no de la foto original, o la fila de entrada pisa a la de salida y la existencia
      // se infla en vez de netearse.
      const applied = new Map<string, Stock>();
      const stocks = recorded.applications.map(({ effect, quantity }) => {
        const identity = stockIdentity(recorded.articleId, effect);
        const base =
          applied.get(identity) ??
          current.get(identity) ??
          Stock.zero(recorded.articleId, effect.warehouseId, effect.lotId, effect.locationId);
        const stock = MovementRules.applyTo(effect, base, quantity);

        applied.set(identity, stock);

        return stock;
      });

      await deps.stocks.saveMany(stocks);

      // Los pares de los que el hecho SACO: los unicos que pueden quedar sin disponible por este
      // movimiento. Una entrada o el destino de un traslado reciben, asi que su aviso es el umbral.
      const outKeys = new Set(
        movement.effects
          .filter((effect) => effect.direction === "out")
          .map((effect) => pairIdentity(movement.articleId, effect.warehouseId)),
      );
      // Todo par tocado entra a la cuenta cuando el movimiento tiene una salida —aunque el cero solo
      // se mira en los pares de los que saco—; una entrada solo mira los que tienen minimo, que es lo
      // que ya hacia, y sin minimos no paga ninguna lectura.
      const alertPairs =
        outbound === null
          ? pairs.filter((pair) => thresholds.has(pairIdentity(pair.articleId, pair.warehouseId)))
          : pairs;
      const alerts = await stockAlerts(deps, alertPairs, outKeys, thresholds, reserved);

      // Adentro de la transaccion: el aviso y el hecho commitean juntos —un sink que falla revierte
      // el registro y nada queda a medias, y el reintento sale por read-back antes de llegar aca,
      // asi que un mismo id no se empuja dos veces. El puerto es la cola durable del anfitrion, no el
      // envio: la distribucion que puede fallar vive afuera del motor.
      if (alerts.length > 0) {
        await deps.alerts.emit(alerts);
      }

      return { status: "recorded", movement: recorded, stocks, alerts };
    });

    return registration;
  }
}
