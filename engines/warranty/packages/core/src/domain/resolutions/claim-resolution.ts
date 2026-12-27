import { Decimal } from "@pazos-dev/money";
import { ClaimId, Quantity } from "../shared/index.js";
import { ResolutionError } from "./errors.js";
import { ResolutionRules } from "./rules.js";
import { ResolutionLine } from "./value-objects/resolution-line.js";

export interface ClaimResolutionProps {
  readonly claimId: unknown;
  readonly revision: unknown;
  readonly lines: unknown;
  readonly actorId: unknown;
  readonly reason: unknown;
  readonly recordedAt: unknown;
  readonly claimQuantity: unknown;
  readonly unitSubject?: unknown;
}

/**
 * Revision inmutable de la resolucion vigente de un reclamo.
 * La suma exacta de todas las lineas debe igualar la cantidad reclamada; un reclamo de unidad
 * solo admite una linea de cantidad 1. Conserva actor, motivo e instante de registro.
 */
export class ClaimResolution {
  readonly claimId: ClaimId;
  readonly revision: number;
  readonly lines: readonly ResolutionLine[];
  readonly actorId: string;
  readonly reason: string;
  readonly #recordedAt: Date;

  private constructor(args: {
    readonly claimId: ClaimId;
    readonly revision: number;
    readonly lines: readonly ResolutionLine[];
    readonly actorId: string;
    readonly reason: string;
    readonly recordedAt: Date;
  }) {
    this.claimId = args.claimId;
    this.revision = args.revision;
    this.lines = args.lines;
    this.actorId = args.actorId;
    this.reason = args.reason;
    this.#recordedAt = args.recordedAt;
    Object.freeze(this);
  }

  static create(props: ClaimResolutionProps): ClaimResolution {
    if (!isObject(props)) {
      throw ResolutionError.invalidResolution();
    }
    const claimId = requireClaimId(props.claimId);
    const revision = ResolutionRules.requireRevision(props.revision);
    const lines = parseLines(props.lines);
    const actorId = ResolutionRules.requireActorId(props.actorId);
    const reason = ResolutionRules.requireReason(props.reason);
    const recordedAt = ResolutionRules.parseRecordedAt(props.recordedAt);
    const claimQuantity = requireClaimQuantity(props.claimQuantity);
    const unitSubject = parseUnitSubject(props.unitSubject);
    if (unitSubject) {
      const only = lines[0];
      if (
        lines.length !== 1 ||
        only === undefined ||
        !only.quantity.isOne ||
        !claimQuantity.isOne
      ) {
        throw ResolutionError.unitSubjectLineRequired();
      }
    }
    const total = sumLines(lines, false);
    if (total.compare(Decimal.fromDecimal(claimQuantity.toDecimal())) !== 0) {
      throw ResolutionError.quantitySumMismatch(claimQuantity.toDecimal(), total.toDecimal());
    }
    return new ClaimResolution({ claimId, revision, lines, actorId, reason, recordedAt });
  }

  static rehydrate(props: ClaimResolutionProps): ClaimResolution {
    return ClaimResolution.create(props);
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  get allRejected(): boolean {
    return this.lines.every((line) => line.isReject);
  }

  totalQuantity(): Decimal {
    return sumLines(this.lines, false);
  }

  effectiveQuantity(): Decimal {
    return sumLines(this.lines, true);
  }

  reservedQuantity(): Decimal {
    return this.effectiveQuantity();
  }

  equals(other: ClaimResolution): boolean {
    if (!(other instanceof ClaimResolution)) return false;
    return (
      this.claimId.equals(other.claimId) &&
      this.revision === other.revision &&
      this.actorId === other.actorId &&
      this.reason === other.reason &&
      this.#recordedAt.getTime() === other.#recordedAt.getTime() &&
      this.lines.length === other.lines.length &&
      this.lines.every((line, index) => line.equals(other.lines[index] as ResolutionLine))
    );
  }
}

function parseLines(value: unknown): readonly ResolutionLine[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw ResolutionError.invalidLines();
  }
  const lines: ResolutionLine[] = [];
  for (const item of value) {
    if (!(item instanceof ResolutionLine)) {
      throw ResolutionError.invalidLines("resolution lines must be ResolutionLine instances");
    }
    lines.push(item);
  }
  ResolutionRules.assertUniqueLineIds(lines);
  return Object.freeze(lines.toSorted((left, right) => compareText(left.lineId, right.lineId)));
}

function sumLines(lines: readonly ResolutionLine[], effectiveOnly: boolean): Decimal {
  let total = Decimal.fromDecimal("0");
  for (const line of lines) {
    if (effectiveOnly && line.isReject) continue;
    total = total.add(Decimal.fromDecimal(line.quantity.toDecimal()));
  }
  return total;
}

function requireClaimId(value: unknown): ClaimId {
  if (!(value instanceof ClaimId)) {
    throw ResolutionError.invalidClaimId();
  }
  return value;
}

function requireClaimQuantity(value: unknown): Quantity {
  if (!(value instanceof Quantity)) {
    throw ResolutionError.invalidResolution("claimQuantity must be a Quantity");
  }
  return value;
}

function parseUnitSubject(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") {
    throw ResolutionError.invalidResolution("unitSubject must be a boolean");
  }
  return value;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
