import { Decimal } from "@pazos-dev/money";
import { TextRules } from "../shared/rules/text.js";
import type { ServiceRef, StepDto, LineStep, TemplateRef } from "./dto.js";
import { LineError } from "./errors.js";

export const LINE_STATUSES = Object.freeze([
  "pending",
  "authorized",
  "in_progress",
  "done",
  "on_hold",
  "cancelled",
] as const);
export type LineStatus = (typeof LINE_STATUSES)[number];

/** Validaciones y normalizaciones de una linea; todas fallan con LineError. */
export class LineRules {
  private constructor() {}

  static requireDescription(value: unknown): string {
    return TextRules.requireText(value, () => LineError.invalidDescription());
  }

  static requireReason(value: unknown): string {
    return TextRules.requireText(value, () => LineError.reasonRequired());
  }

  static requireQuantity(value: unknown): Decimal {
    if (!(value instanceof Decimal) || value.coefficient <= 0n) {
      throw LineError.invalidQuantity();
    }
    return value;
  }

  static isEstimate(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) > 0;
  }

  static requireTemplate({ templateId, version }: TemplateRef): TemplateRef {
    const invalid = () => LineError.invalidTemplate();
    if (!Number.isSafeInteger(version) || version < 1) throw invalid();
    return Object.freeze({ templateId: TextRules.requireText(templateId, invalid), version });
  }

  static requireService(value: ServiceRef): ServiceRef {
    const invalid = () => LineError.invalidService();
    const { serviceId, variantId, snapshot } = value;
    const { name, variantName, estimatedMinutes } = snapshot ?? {};
    if (
      estimatedMinutes !== undefined &&
      !(Number.isSafeInteger(estimatedMinutes) && estimatedMinutes >= 0)
    ) {
      throw invalid();
    }
    return Object.freeze({
      serviceId: TextRules.requireText(serviceId, invalid),
      ...(variantId === undefined ? {} : { variantId: TextRules.requireText(variantId, invalid) }),
      snapshot: Object.freeze({
        name: TextRules.requireText(name, invalid),
        ...(variantName === undefined
          ? {}
          : { variantName: TextRules.requireText(variantName, invalid) }),
        ...(estimatedMinutes === undefined ? {} : { estimatedMinutes }),
      }),
    });
  }

  static requireSteps(steps: readonly StepDto[]): readonly LineStep[] {
    const invalid = () => LineError.invalidStep();
    // El spread convierte los huecos en undefined, que map saltearia.
    const parsed = [...steps].map((step) =>
      Object.freeze({
        id: TextRules.requireText(step?.id, invalid),
        label: TextRules.requireText(step.label, invalid),
        done: step.done === true,
      }),
    );
    if (new Set(parsed.map((step) => step.id)).size !== parsed.length) {
      throw invalid();
    }
    return Object.freeze(parsed);
  }

  static requireAssignees(actorIds: readonly string[]): readonly string[] {
    const invalid = () => LineError.invalidAssignee();
    // Sin esto el spread partiria un texto en caracteres.
    if (!Array.isArray(actorIds)) throw invalid();
    const parsed = [...(actorIds as readonly string[])].map((actorId) =>
      TextRules.requireText(actorId, invalid),
    );
    if (new Set(parsed).size !== parsed.length) {
      throw invalid();
    }
    return Object.freeze(parsed);
  }
}
