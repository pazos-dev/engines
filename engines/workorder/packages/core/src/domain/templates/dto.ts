import type { Decimal } from "@pazos-dev/money";
import type { ServiceRef } from "../lines/dto.js";
import type { MaterialQuantity } from "../materials/dto.js";

/** Paso de una plantilla: nace sin hacer al copiarse. */
export interface TemplateStep {
  readonly id: string;
  readonly label: string;
}

export interface TemplateLineDto {
  readonly description: string;
  readonly quantity: Decimal;
  readonly service?: ServiceRef;
  readonly steps?: readonly TemplateStep[];
  readonly materials?: readonly MaterialQuantity[];
  readonly estimatedMinutes?: number;
}

export interface TemplateLine extends TemplateLineDto {
  readonly steps: readonly TemplateStep[];
  readonly materials: readonly MaterialQuantity[];
}

/** El contenido completo de una version. */
export interface TemplateContentDto {
  readonly name: string;
  readonly lines: readonly TemplateLineDto[];
  readonly at: Date;
  readonly actorId: string;
}

export type CreateTemplateDto = TemplateContentDto & { readonly id: string };

export interface TemplateVersion {
  readonly version: number;
  readonly name: string;
  readonly lines: readonly TemplateLine[];
  /** Milisegundos de epoca. */
  readonly at: number;
  readonly actorId: string;
}

export interface TemplateRetirement {
  readonly at: number;
  readonly actorId: string;
}

export type StoredTemplateLineDto = Omit<TemplateLine, "quantity" | "materials"> & {
  readonly quantity: string;
  readonly materials: readonly {
    readonly materialRef: string;
    readonly quantity: string;
    readonly unit: string;
  }[];
};

/** Plantilla guardada tal como la entrega un adaptador, con las versiones en orden. */
export interface StoredTemplateDto {
  readonly id: string;
  readonly versions: readonly {
    readonly name: string;
    readonly lines: readonly StoredTemplateLineDto[];
    readonly actorId: string;
    readonly at: number;
  }[];
  readonly retired?: TemplateRetirement;
}

/** Que version copiar (la vigente si se omite) y con que ids de linea (generados si se omiten). */
export interface TemplateCopyDto {
  readonly version?: number;
  readonly lineIds?: readonly string[];
  readonly newId: () => string;
}
