import type { Quantity } from "../../shared/index.js";
import { ResolutionError } from "../errors.js";
import { ResolutionRules } from "../rules.js";
import type { ResolutionEffect, ResolutionLineKind } from "../rules.js";

export interface ResolutionLineProps {
  readonly lineId: unknown;
  readonly kind: unknown;
  readonly quantity: unknown;
  readonly effect?: unknown;
  readonly description?: unknown;
  readonly notes?: unknown;
}

/**
 * Linea tipada de una resolucion de reclamo: cantidad exacta positiva, efecto de cobertura
 * explicito y descripcion obligatoria para rechazo u otro; inmutable una vez creada.
 */
export class ResolutionLine {
  readonly lineId: string;
  readonly kind: ResolutionLineKind;
  readonly quantity: Quantity;
  readonly effect: ResolutionEffect;
  readonly description?: string;
  readonly notes?: string;

  private constructor(args: {
    readonly lineId: string;
    readonly kind: ResolutionLineKind;
    readonly quantity: Quantity;
    readonly effect: ResolutionEffect;
    readonly description: string | undefined;
    readonly notes: string | undefined;
  }) {
    this.lineId = args.lineId;
    this.kind = args.kind;
    this.quantity = args.quantity;
    this.effect = args.effect;
    if (args.description !== undefined) {
      this.description = args.description;
    }
    if (args.notes !== undefined) {
      this.notes = args.notes;
    }
    Object.freeze(this);
  }

  static create(props: ResolutionLineProps): ResolutionLine {
    if (!isObject(props)) {
      throw ResolutionError.invalidLine();
    }
    const lineId = ResolutionRules.requireLineId(props.lineId);
    const kind = ResolutionRules.parseLineKind(props.kind);
    const quantity = ResolutionRules.requireQuantity(props.quantity);
    const effect = ResolutionRules.resolveEffect(kind, props.effect);
    const description = ResolutionRules.requireDescription(kind, props.description);
    const notes = ResolutionRules.optionalNotes(props.notes);
    return new ResolutionLine({ lineId, kind, quantity, effect, description, notes });
  }

  get isReject(): boolean {
    return this.kind === "reject";
  }

  equals(other: ResolutionLine): boolean {
    if (!(other instanceof ResolutionLine)) return false;
    return (
      this.lineId === other.lineId &&
      this.kind === other.kind &&
      this.effect === other.effect &&
      this.quantity.equals(other.quantity) &&
      this.description === other.description &&
      this.notes === other.notes
    );
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
