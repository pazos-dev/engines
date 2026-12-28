import { ClaimId, GrantId, InstantRules } from "../shared/index.js";
import { ExecutionReference, ExecutionRules } from "../executions/index.js";
import { GrantError } from "./errors.js";

export interface ReplacementProvenanceProps {
  readonly previousGrantId: unknown;
  readonly claimId: unknown;
  readonly resolutionRevision: unknown;
  readonly lineId: unknown;
  readonly executionId: unknown;
  readonly transferId: unknown;
  readonly effectiveAt: unknown;
  readonly reference: unknown;
}

export interface ReplacementProvenanceJSON {
  readonly previousGrantId: string;
  readonly claimId: string;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly transferId: string;
  readonly effectiveAt: string;
  readonly reference: {
    readonly source: string;
    readonly resourceType: string;
    readonly resourceId: string;
  };
}

/**
 * Trazabilidad inmutable de una garantia sucesora: garantia origen, reclamo, revision, linea,
 * ejecucion, transferencia y referencia opaca de entrega de reemplazo.
 */
export class ReplacementProvenance {
  readonly previousGrantId: GrantId;
  readonly claimId: ClaimId;
  readonly resolutionRevision: number;
  readonly lineId: string;
  readonly executionId: string;
  readonly transferId: string;
  readonly #effectiveAt: Date;
  readonly reference: ExecutionReference;

  private constructor(args: {
    readonly previousGrantId: GrantId;
    readonly claimId: ClaimId;
    readonly resolutionRevision: number;
    readonly lineId: string;
    readonly executionId: string;
    readonly transferId: string;
    readonly effectiveAt: Date;
    readonly reference: ExecutionReference;
  }) {
    this.previousGrantId = args.previousGrantId;
    this.claimId = args.claimId;
    this.resolutionRevision = args.resolutionRevision;
    this.lineId = args.lineId;
    this.executionId = args.executionId;
    this.transferId = args.transferId;
    this.#effectiveAt = args.effectiveAt;
    this.reference = args.reference;
    Object.freeze(this);
  }

  static create(props: ReplacementProvenanceProps): ReplacementProvenance {
    if (!isObject(props)) {
      throw GrantError.invalidReplacementProvenance();
    }
    const previousGrantId =
      props.previousGrantId instanceof GrantId
        ? props.previousGrantId
        : GrantId.from(props.previousGrantId);
    const claimId = props.claimId instanceof ClaimId ? props.claimId : ClaimId.from(props.claimId);
    if (
      typeof props.resolutionRevision !== "number" ||
      !Number.isInteger(props.resolutionRevision) ||
      props.resolutionRevision < 1
    ) {
      throw GrantError.invalidReplacementProvenance(
        "replacement provenance resolutionRevision must be an integer greater than or equal to 1",
      );
    }
    const lineId = requireProvenanceText(props.lineId, "lineId");
    const executionId = requireProvenanceText(props.executionId, "executionId");
    const transferId = requireProvenanceText(props.transferId, "transferId");
    const effectiveAt = InstantRules.parseInstant(props.effectiveAt, () =>
      GrantError.invalidReplacementProvenance(
        "replacement provenance effectiveAt must be a valid UTC instant",
      ),
    );
    let reference: ExecutionReference;
    try {
      reference = ExecutionReference.from(props.reference);
      ExecutionRules.assertReferenceContract("replacement", reference);
    } catch {
      throw GrantError.invalidReplacementProvenance(
        "replacement provenance reference must be host:replacement-delivery",
      );
    }
    return new ReplacementProvenance({
      previousGrantId,
      claimId,
      resolutionRevision: props.resolutionRevision,
      lineId,
      executionId,
      transferId,
      effectiveAt,
      reference,
    });
  }

  static from(value: unknown): ReplacementProvenance {
    if (value instanceof ReplacementProvenance) {
      return value;
    }
    return ReplacementProvenance.create(value as ReplacementProvenanceProps);
  }

  static fromJSON(value: unknown): ReplacementProvenance {
    return ReplacementProvenance.from(value);
  }

  get effectiveAt(): Date {
    return new Date(this.#effectiveAt.getTime());
  }

  equals(other: ReplacementProvenance): boolean {
    return (
      other instanceof ReplacementProvenance &&
      this.previousGrantId.equals(other.previousGrantId) &&
      this.claimId.equals(other.claimId) &&
      this.resolutionRevision === other.resolutionRevision &&
      this.lineId === other.lineId &&
      this.executionId === other.executionId &&
      this.transferId === other.transferId &&
      this.#effectiveAt.getTime() === other.#effectiveAt.getTime() &&
      this.reference.equals(other.reference)
    );
  }

  toJSON(): ReplacementProvenanceJSON {
    return {
      previousGrantId: this.previousGrantId.value,
      claimId: this.claimId.value,
      resolutionRevision: this.resolutionRevision,
      lineId: this.lineId,
      executionId: this.executionId,
      transferId: this.transferId,
      effectiveAt: this.#effectiveAt.toISOString(),
      reference: this.reference.toJSON(),
    };
  }
}

function requireProvenanceText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw GrantError.invalidReplacementProvenance(
      `replacement provenance ${field} must be a non-empty string`,
    );
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
