import { comparableValue } from "../compatibility/compatibility.js";
import ServiceGuard from "./serviceGuard.js";
import { ServiceVariantAmbiguousError } from "./serviceErrors.js";
import type Service from "./service.js";

export type ServiceTargetValue = { readonly attributeId: string; readonly value: string };

export interface ServiceVariantData {
  readonly id: string;
  readonly name: string;
  readonly target: readonly ServiceTargetValue[];
  readonly estimatedTimeMin?: number | null;
}

const signatureOf = (target: readonly ServiceTargetValue[]): string =>
  JSON.stringify(
    target
      .map((pair): readonly [string, string] => [pair.attributeId, comparableValue(pair.value)])
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );

/**
 * Variante comercial de un servicio: qué equipos cubre su objetivo.
 *
 * El constructor es la única puerta y no tiene mutadores. El objetivo guarda el
 * valor crudo para mostrarlo; el plegado se usa solo para comparar y firmar.
 */
export default class ServiceVariant {
  private readonly _id: string;
  private readonly _name: string;
  private readonly _target: readonly ServiceTargetValue[];
  private readonly _estimatedTimeMin: number | null;
  private readonly _signature: string;

  constructor({ id, name, target, estimatedTimeMin = null }: ServiceVariantData) {
    ServiceGuard.validId(id);
    ServiceGuard.validName(name);
    ServiceGuard.validVariantTarget(target);
    ServiceGuard.validEstimatedTimeMin(estimatedTimeMin);

    this._id = id;
    this._name = name;
    // Copia congelada de los pares: quien construye ya no puede romper el objetivo.
    this._target = Object.freeze(
      target.map(({ attributeId, value }) => Object.freeze({ attributeId, value })),
    );
    this._estimatedTimeMin = estimatedTimeMin;
    this._signature = signatureOf(this._target);
    Object.freeze(this);
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  /** Los pares que cubren la variante, en el orden declarado y con su valor crudo. */
  get target(): readonly ServiceTargetValue[] {
    return this._target;
  }

  /** `null` significa que hereda el tiempo estimado del servicio (S10). */
  get estimatedTimeMin(): number | null {
    return this._estimatedTimeMin;
  }

  /** Cuántos pares exige el objetivo; gana la variante más específica (S4). */
  get specificity(): number {
    return this._target.length;
  }

  /** Firma plegada del objetivo, independiente del orden de los pares. */
  get signature(): string {
    return this._signature;
  }
}

/**
 * Resuelve la variante del servicio que cubre el equipo (S4).
 *
 * Sin variantes que cubran el equipo el servicio es general y devuelve `null`.
 * Si dos variantes distintas empatan en la máxima especificidad, falla en vez de
 * elegir una por orden de declaración.
 */
export const resolveServiceVariant = (
  service: Service,
  values: readonly ServiceTargetValue[],
): ServiceVariant | null => {
  ServiceGuard.validTarget(values);

  const equipment = new Map<string, string>();

  for (const pair of values) {
    equipment.set(pair.attributeId, comparableValue(pair.value));
  }

  let winner: ServiceVariant | null = null;
  let winners = 0;

  for (const variant of service.variants) {
    const covered = variant.target.every(
      (pair) => equipment.get(pair.attributeId) === comparableValue(pair.value),
    );

    if (!covered) {
      continue;
    }

    if (winner === null || variant.specificity > winner.specificity) {
      winner = variant;
      winners = 1;
    } else if (variant.specificity === winner.specificity) {
      winners += 1;
    }
  }

  if (winners > 1) {
    throw new ServiceVariantAmbiguousError(service.id);
  }

  return winner;
};
