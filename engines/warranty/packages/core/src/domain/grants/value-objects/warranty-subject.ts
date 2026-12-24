import { PhysicalReference, Quantity, SellableId, UnitId } from "../../shared/index.js";
import { GrantError } from "../errors.js";

export type GrantSubjectKind = "quantity" | "unit";

export interface QuantitySubjectProps {
  readonly sellableId: unknown;
  readonly quantity: unknown;
  readonly physicalReferences?: unknown;
}

export interface UnitSubjectProps {
  readonly sellableId: unknown;
  readonly unitId: unknown;
  readonly physicalReferences?: unknown;
}

export interface WarrantySubjectJSON {
  readonly kind: GrantSubjectKind;
  readonly sellableId: string;
  readonly quantity: string;
  readonly unitId?: string;
  readonly physicalReferences: readonly { readonly type: string; readonly value: string }[];
}

/**
 * Sujeto de una garantia: cantidad exacta de un sellable o una unidad fisica con cantidad implicita
 * uno. Conserva referencias fisicas opacas opcionales sin asumir formato ni unicidad global.
 */
export class WarrantySubject {
  readonly kind: GrantSubjectKind;
  readonly sellableId: SellableId;
  readonly quantity: Quantity;
  readonly unitId?: UnitId;
  readonly physicalReferences: readonly PhysicalReference[];

  private constructor(
    kind: GrantSubjectKind,
    sellableId: SellableId,
    quantity: Quantity,
    unitId: UnitId | undefined,
    physicalReferences: readonly PhysicalReference[],
  ) {
    this.kind = kind;
    this.sellableId = sellableId;
    this.quantity = quantity;
    if (unitId !== undefined) {
      this.unitId = unitId;
    }
    this.physicalReferences = physicalReferences;
    Object.freeze(this);
  }

  static quantity(props: QuantitySubjectProps): WarrantySubject {
    if (!isObject(props)) {
      throw GrantError.invalidSubject("quantity subject props must be an object");
    }
    if (!(props.sellableId instanceof SellableId)) {
      throw GrantError.invalidSubject("subject sellableId must be a SellableId");
    }
    if (!(props.quantity instanceof Quantity)) {
      throw GrantError.invalidSubject("quantity subject requires a Quantity");
    }
    return new WarrantySubject(
      "quantity",
      props.sellableId,
      props.quantity,
      undefined,
      parsePhysicalReferences(props.physicalReferences),
    );
  }

  static unit(props: UnitSubjectProps): WarrantySubject {
    if (!isObject(props)) {
      throw GrantError.invalidSubject("unit subject props must be an object");
    }
    if (!(props.sellableId instanceof SellableId)) {
      throw GrantError.invalidSubject("subject sellableId must be a SellableId");
    }
    if (!(props.unitId instanceof UnitId)) {
      throw GrantError.invalidSubject("unit subject requires a UnitId");
    }
    return new WarrantySubject(
      "unit",
      props.sellableId,
      Quantity.one(),
      props.unitId,
      parsePhysicalReferences(props.physicalReferences),
    );
  }

  equals(other: WarrantySubject): boolean {
    return (
      other instanceof WarrantySubject &&
      this.kind === other.kind &&
      this.sellableId.equals(other.sellableId) &&
      this.quantity.equals(other.quantity) &&
      sameOptionalUnit(this.unitId, other.unitId) &&
      sameReferences(this.physicalReferences, other.physicalReferences)
    );
  }

  toJSON(): WarrantySubjectJSON {
    return {
      kind: this.kind,
      sellableId: this.sellableId.value,
      quantity: this.quantity.toDecimal(),
      ...(this.unitId !== undefined ? { unitId: this.unitId.value } : {}),
      physicalReferences: this.physicalReferences.map((reference) => reference.toJSON()),
    };
  }
}

function parsePhysicalReferences(value: unknown): readonly PhysicalReference[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw GrantError.invalidSubject("subject physicalReferences must be a list");
  }
  const items: PhysicalReference[] = [];
  for (const item of value) {
    if (!(item instanceof PhysicalReference)) {
      throw GrantError.invalidSubject(
        "subject physicalReferences must contain PhysicalReference instances",
      );
    }
    items.push(item);
  }
  return Object.freeze(items);
}

function sameOptionalUnit(left: UnitId | undefined, right: UnitId | undefined): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.equals(right);
}

function sameReferences(
  left: readonly PhysicalReference[],
  right: readonly PhysicalReference[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((reference, index) => {
    const other = right[index];
    return other !== undefined && reference.equals(other);
  });
}

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
