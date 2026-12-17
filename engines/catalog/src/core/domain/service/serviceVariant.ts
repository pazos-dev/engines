import ServiceGuard from "./serviceGuard.js";
import { ServiceVariantAmbiguousError } from "./serviceErrors.js";
import ServiceRules from "./serviceRules.js";
import type Service from "./service.js";

export type ServiceTargetValue = { readonly attributeId: string; readonly value: string };

export interface ServiceVariantData {
  readonly id: string;
  readonly name: string;
  readonly target: readonly ServiceTargetValue[];
  readonly estimatedTimeMin?: number | null;
}

export default class ServiceVariant {
  private readonly _id: string;
  private readonly _name: string;
  private readonly _target: readonly ServiceTargetValue[];
  private readonly _estimatedTimeMin: number | null;
  private readonly _foldedTarget: ReadonlyMap<string, string>;
  private readonly _signature: string;

  constructor({ id, name, target, estimatedTimeMin = null }: ServiceVariantData) {
    ServiceGuard.validId(id);
    ServiceGuard.validName(name);
    ServiceGuard.validVariantTarget(target);
    ServiceGuard.validEstimatedTimeMin(estimatedTimeMin);

    this._id = id;
    this._name = name;
    this._target = Object.freeze(
      target.map(({ attributeId, value }) => Object.freeze({ attributeId, value })),
    );
    this._estimatedTimeMin = estimatedTimeMin;
    // El objetivo se pliega una sola vez: la firma y el matching lo reusan.
    this._foldedTarget = ServiceRules.foldedTarget(this._target);
    this._signature = ServiceRules.targetSignature(this._foldedTarget);
    Object.freeze(this);
  }

  get id(): string {
    return this._id;
  }

  get name(): string {
    return this._name;
  }

  get target(): readonly ServiceTargetValue[] {
    return this._target;
  }

  get estimatedTimeMin(): number | null {
    return this._estimatedTimeMin;
  }

  get specificity(): number {
    return this._target.length;
  }

  get signature(): string {
    return this._signature;
  }

  matches(equipment: ReadonlyMap<string, string>): boolean {
    return ServiceRules.coversEquipment(this._foldedTarget, equipment);
  }
}

export const resolveServiceVariant = (
  service: Service,
  values: readonly ServiceTargetValue[],
): ServiceVariant | null => {
  ServiceGuard.validTarget(values);

  const equipment = ServiceRules.equipmentOf(values);
  let winner: ServiceVariant | null = null;
  let winners = 0;

  for (const variant of service.variants) {
    if (!variant.matches(equipment)) {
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
