import type { ServiceRef, TemplateLineDto, TemplateStep } from "../../domain/index.js";
import type { PlannedMaterialDto } from "../orders/dto.js";

export interface TemplateContentInput {
  readonly name: string;
  readonly lines: readonly TemplateLineDto[];
}

export type CreateTemplateInput = TemplateContentInput & { readonly idempotencyKey: string };

export interface RetireTemplateInput {
  readonly idempotencyKey: string;
  readonly templateId: string;
  readonly expectedVersion: number;
}

/** El contenido reemplaza entero al vigente, en una version nueva. */
export type ReviseTemplateInput = TemplateContentInput & RetireTemplateInput;

export interface TemplateLineViewDto {
  readonly description: string;
  readonly quantity: string;
  readonly service?: ServiceRef;
  readonly steps: readonly TemplateStep[];
  readonly materials: readonly PlannedMaterialDto[];
  readonly estimatedMinutes?: number;
}

export interface TemplateVersionDto {
  readonly version: number;
  readonly name: string;
  readonly lines: readonly TemplateLineViewDto[];
  readonly actorId: string;
  readonly at: string;
}

export interface TemplateDto {
  readonly id: string;
  /** Numero y nombre de la version vigente, que es la ultima de `versions`. */
  readonly version: number;
  readonly name: string;
  readonly versions: readonly TemplateVersionDto[];
  readonly retired?: { readonly at: string; readonly actorId: string };
}

export interface TemplateChangeResult {
  readonly status: "applied" | "replayed";
  readonly template: TemplateDto;
}

export interface TemplateListFilter {
  readonly retired?: boolean;
}
