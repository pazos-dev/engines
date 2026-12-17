import { comparableValue } from "../compatibility/compatibility.js";
import type Service from "./service.js";
import type { default as ServiceVariant, ServiceTargetValue } from "./serviceVariant.js";

export default class ServiceRules {
  static isNonEmptyText(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
  }

  static isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value > 0;
  }

  static uniqueIds(ids: readonly string[]): readonly string[] {
    return [...new Set(ids)];
  }

  static foldedTarget(target: readonly ServiceTargetValue[]): ReadonlyMap<string, string> {
    const folded = new Map<string, string>();

    for (const pair of target) {
      folded.set(pair.attributeId, comparableValue(pair.value));
    }

    return folded;
  }

  static targetSignature(foldedTarget: ReadonlyMap<string, string>): string {
    return JSON.stringify(
      [...foldedTarget.entries()].toSorted(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0,
      ),
    );
  }

  static equipmentOf(values: readonly ServiceTargetValue[]): ReadonlyMap<string, string> {
    return ServiceRules.foldedTarget(values);
  }

  static coversEquipment(
    target: ReadonlyMap<string, string>,
    equipment: ReadonlyMap<string, string>,
  ): boolean {
    for (const [attributeId, value] of target) {
      if (equipment.get(attributeId) !== value) {
        return false;
      }
    }

    return true;
  }

  static effectiveEstimatedTimeMin(
    service: Service,
    variant: ServiceVariant | null,
  ): number | null {
    return variant?.estimatedTimeMin ?? service.estimatedTimeMin ?? null;
  }
}
