import { DirectionRules } from "../shared/index.js";
import type { CounterpartyId, Direction, GrantId } from "../shared/index.js";
import { EvidenceReference, EvidenceRules } from "../evidence/index.js";
import type { WarrantyPolicySnapshot } from "../policies/index.js";
import type { PolicyStartsOn } from "../policies/index.js";
import { GrantError } from "./errors.js";
import { ReplacementProvenance } from "./replacement-provenance.js";
import { GrantRules } from "./rules.js";
import type { GrantOrigin, HistoricalGrantState } from "./rules.js";
import type { GrantSourceFact } from "./source-fact.js";
import type { WarrantySubject } from "./value-objects/index.js";

/** Props de construccion de una garantia otorgada o recibida. */
export interface WarrantyGrantProps {
  readonly id: unknown;
  readonly direction: unknown;
  readonly subject: unknown;
  readonly counterpartyId: unknown;
  readonly snapshot: unknown;
  readonly origin: unknown;
  readonly recordedAt: unknown;
  readonly occurredAt?: unknown;
  readonly startsAt?: unknown;
  readonly endsAt?: unknown;
  readonly sourceFact?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
  readonly historicalState?: unknown;
  readonly historicalFactVerified?: unknown;
  readonly evidence?: unknown;
  readonly replacementProvenance?: unknown;
}

/**
 * Garantia otorgada (issued) o recibida (received) con sujeto por cantidad o unidad, snapshot
 * congelado de condiciones, origen inmutable, hecho de origen y evidencia auditada. Las fechas
 * desconocidas quedan nulas; nunca se inventa un inicio o fin.
 */
export class WarrantyGrant {
  readonly id: GrantId;
  readonly direction: Direction;
  readonly subject: WarrantySubject;
  readonly counterpartyId: CounterpartyId;
  readonly snapshot: WarrantyPolicySnapshot;
  readonly origin: GrantOrigin;
  readonly startsOn: PolicyStartsOn;
  readonly sourceFact?: GrantSourceFact;
  readonly actorId?: string;
  readonly reason?: string;
  readonly historicalState?: HistoricalGrantState;
  readonly historicalFactVerified: boolean;
  readonly evidence: readonly EvidenceReference[];
  readonly replacementProvenance?: ReplacementProvenance;
  readonly #recordedAt: Date;
  readonly #occurredAt: Date | undefined;
  readonly #startsAt: Date | undefined;
  readonly #endsAt: Date | undefined;

  private constructor(args: {
    readonly id: GrantId;
    readonly direction: Direction;
    readonly subject: WarrantySubject;
    readonly counterpartyId: CounterpartyId;
    readonly snapshot: WarrantyPolicySnapshot;
    readonly origin: GrantOrigin;
    readonly recordedAt: Date;
    readonly occurredAt: Date | undefined;
    readonly startsAt: Date | undefined;
    readonly endsAt: Date | undefined;
    readonly sourceFact: GrantSourceFact | undefined;
    readonly actorId: string | undefined;
    readonly reason: string | undefined;
    readonly historicalState: HistoricalGrantState | undefined;
    readonly historicalFactVerified: boolean;
    readonly evidence: readonly EvidenceReference[];
    readonly replacementProvenance: ReplacementProvenance | undefined;
  }) {
    this.id = args.id;
    this.direction = args.direction;
    this.subject = args.subject;
    this.counterpartyId = args.counterpartyId;
    this.snapshot = args.snapshot;
    this.origin = args.origin;
    this.startsOn = args.snapshot.startsOn;
    if (args.sourceFact !== undefined) {
      this.sourceFact = args.sourceFact;
    }
    if (args.actorId !== undefined) {
      this.actorId = args.actorId;
    }
    if (args.reason !== undefined) {
      this.reason = args.reason;
    }
    if (args.historicalState !== undefined) {
      this.historicalState = args.historicalState;
    }
    this.historicalFactVerified = args.historicalFactVerified;
    this.evidence = args.evidence;
    if (args.replacementProvenance !== undefined) {
      this.replacementProvenance = args.replacementProvenance;
    }
    this.#recordedAt = args.recordedAt;
    this.#occurredAt = args.occurredAt;
    this.#startsAt = args.startsAt;
    this.#endsAt = args.endsAt;
    Object.freeze(this);
  }

  static create(props: WarrantyGrantProps): WarrantyGrant {
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      throw GrantError.invalidGrant("grant props must be an object");
    }
    const id = GrantRules.requireGrantId(props.id);
    const direction = DirectionRules.parse(props.direction);
    const subject = GrantRules.requireSubject(props.subject);
    const counterpartyId = GrantRules.requireCounterpartyId(props.counterpartyId);
    const snapshot = GrantRules.requireSnapshot(props.snapshot);
    if (snapshot.direction !== direction) {
      throw GrantError.invalidSnapshot("grant snapshot direction does not match grant direction");
    }
    if (snapshot.tracking !== subject.kind) {
      throw GrantError.invalidSnapshot("grant snapshot tracking does not match grant subject");
    }
    const origin = GrantRules.parseOrigin(props.origin);
    const recordedAt = GrantRules.parseRecordedAt(props.recordedAt);
    const occurredAt = GrantRules.optionalInstant(props.occurredAt, () =>
      GrantError.invalidOccurredAt(),
    );
    const startsAt = GrantRules.optionalInstant(props.startsAt, () => GrantError.invalidStartsAt());
    const requestedEndsAt = GrantRules.optionalInstant(props.endsAt, () =>
      GrantError.invalidEndsAt(),
    );
    const replacementProvenance =
      props.replacementProvenance === undefined || props.replacementProvenance === null
        ? undefined
        : ReplacementProvenance.from(props.replacementProvenance);
    if (origin === "replacement") {
      if (replacementProvenance === undefined) {
        throw GrantError.invalidReplacementProvenance(
          "replacement grant requires replacement provenance",
        );
      }
      if (replacementProvenance.previousGrantId.equals(id)) {
        throw GrantError.replacementCycle();
      }
    } else if (replacementProvenance !== undefined) {
      throw GrantError.invalidReplacementProvenance(
        "only replacement grants can carry replacement provenance",
      );
    }
    const endsAt = resolveEndsAt(snapshot, startsAt, requestedEndsAt, origin);
    const sourceFact = GrantRules.resolveSourceFact(
      GrantRules.optionalSourceFact(props.sourceFact),
      subject,
    );
    const actorId = GrantRules.optionalText(props.actorId, () => GrantError.invalidActorId());
    const reason = GrantRules.optionalText(props.reason, () => GrantError.invalidReason());
    const historicalState =
      props.historicalState === undefined || props.historicalState === null
        ? undefined
        : GrantRules.parseHistoricalState(props.historicalState);
    const historicalFactVerified = GrantRules.requireHistoricalVerified(
      props.historicalFactVerified,
    );

    if ((origin === "billing" || origin === "import") && sourceFact === undefined) {
      throw GrantError.invalidSourceFact(`${origin} grants require source fact identity`);
    }
    if ((historicalState !== undefined || historicalFactVerified) && origin !== "import") {
      throw GrantError.invalidHistoricalState(
        "historical state and verification are only valid for imported grants",
      );
    }
    if (
      (historicalState === "expired" || historicalState === "annulled") &&
      !historicalFactVerified
    ) {
      throw GrantError.unverifiedHistoricalFact();
    }
    if (historicalState === "expired") {
      if (endsAt !== undefined && endsAt.getTime() > recordedAt.getTime()) {
        throw GrantError.invalidHistoricalState(
          "expired historical grant cannot end after its recordedAt",
        );
      }
      if (startsAt !== undefined && startsAt.getTime() >= recordedAt.getTime()) {
        throw GrantError.invalidHistoricalState(
          "expired historical grant must start before its recordedAt",
        );
      }
    }
    if (origin === "manual" || origin === "import") {
      if (actorId === undefined) throw GrantError.invalidActorId();
      if (reason === undefined) throw GrantError.invalidReason();
    }
    if (snapshot.policyId === undefined && origin !== "replacement") {
      if (actorId === undefined) throw GrantError.invalidActorId();
      if (reason === undefined) throw GrantError.invalidReason();
    }
    const evidence = GrantRules.requireEvidenceList(props.evidence);

    return new WarrantyGrant({
      id,
      direction,
      subject,
      counterpartyId,
      snapshot,
      origin,
      recordedAt,
      occurredAt,
      startsAt,
      endsAt,
      sourceFact,
      actorId,
      reason,
      historicalState,
      historicalFactVerified,
      evidence,
      replacementProvenance,
    });
  }

  static rehydrate(props: WarrantyGrantProps): WarrantyGrant {
    return WarrantyGrant.create(props);
  }

  get recordedAt(): Date {
    return new Date(this.#recordedAt.getTime());
  }

  get occurredAt(): Date | undefined {
    return this.#occurredAt === undefined ? undefined : new Date(this.#occurredAt.getTime());
  }

  get startsAt(): Date | undefined {
    return this.#startsAt === undefined ? undefined : new Date(this.#startsAt.getTime());
  }

  get endsAt(): Date | undefined {
    return this.#endsAt === undefined ? undefined : new Date(this.#endsAt.getTime());
  }

  equals(other: WarrantyGrant): boolean {
    return other instanceof WarrantyGrant && this.id.equals(other.id);
  }

  addEvidence(reference: EvidenceReference): WarrantyGrant {
    if (!(reference instanceof EvidenceReference)) {
      throw GrantError.invalidEvidence("grant evidence must be an EvidenceReference");
    }
    return this.withEvidence([...this.evidence, reference]);
  }

  removeEvidence(documentId: string): WarrantyGrant {
    const id = EvidenceRules.requireDocumentId(documentId);
    if (!this.evidence.some((item) => item.documentId === id)) {
      throw GrantError.evidenceNotFound(id);
    }
    return this.withEvidence(this.evidence.filter((item) => item.documentId !== id));
  }

  private withEvidence(evidence: readonly EvidenceReference[]): WarrantyGrant {
    return new WarrantyGrant({
      id: this.id,
      direction: this.direction,
      subject: this.subject,
      counterpartyId: this.counterpartyId,
      snapshot: this.snapshot,
      origin: this.origin,
      recordedAt: new Date(this.#recordedAt.getTime()),
      occurredAt: copyOptionalDate(this.#occurredAt),
      startsAt: copyOptionalDate(this.#startsAt),
      endsAt: copyOptionalDate(this.#endsAt),
      sourceFact: this.sourceFact,
      actorId: this.actorId,
      reason: this.reason,
      historicalState: this.historicalState,
      historicalFactVerified: this.historicalFactVerified,
      evidence: GrantRules.requireEvidenceList(evidence),
      replacementProvenance: this.replacementProvenance,
    });
  }
}

function resolveEndsAt(
  snapshot: WarrantyPolicySnapshot,
  startsAt: Date | undefined,
  requestedEndsAt: Date | undefined,
  origin: GrantOrigin,
): Date | undefined {
  if (origin === "replacement") {
    if (startsAt === undefined || requestedEndsAt === undefined) {
      throw GrantError.invalidReplacementDates(
        "replacement grant requires explicit startsAt and endsAt",
      );
    }
    if (
      snapshot.replacementPolicy !== "remaining" &&
      requestedEndsAt.getTime() <= startsAt.getTime()
    ) {
      throw GrantError.invalidReplacementDates(
        "replacement grant coverage period must be positive",
      );
    }
    return requestedEndsAt;
  }
  if (startsAt === undefined) {
    if (requestedEndsAt !== undefined) {
      throw GrantError.invalidEndsAt("grant endsAt requires a known startsAt");
    }
    return undefined;
  }
  const derived = snapshot.term.endsAt(startsAt);
  if (requestedEndsAt !== undefined && requestedEndsAt.getTime() !== derived.getTime()) {
    throw GrantError.invalidEndsAt("grant endsAt must match the snapshot term from startsAt");
  }
  return derived;
}

function copyOptionalDate(value: Date | undefined): Date | undefined {
  return value === undefined ? undefined : new Date(value.getTime());
}
