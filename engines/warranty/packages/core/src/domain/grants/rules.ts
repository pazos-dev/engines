import { CounterpartyId, GrantId, InstantRules } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { EvidenceReference } from "../evidence/index.js";
import { WarrantyPolicySnapshot } from "../policies/index.js";
import { GrantError } from "./errors.js";
import type { GrantActivationFact, GrantDateCorrection, GrantLifecycle } from "./lifecycle.js";
import { GrantSourceFact } from "./source-fact.js";
import { WarrantySubject } from "./value-objects/warranty-subject.js";
import type { WarrantyGrant } from "./grant.js";

export const GRANT_ORIGINS = Object.freeze(["billing", "manual", "replacement", "import"] as const);

export type GrantOrigin = (typeof GRANT_ORIGINS)[number];

export const HISTORICAL_GRANT_STATES = Object.freeze(["expired", "annulled"] as const);

export type HistoricalGrantState = (typeof HISTORICAL_GRANT_STATES)[number];

/** Estados efectivos derivados de la vigencia y los hechos del ciclo de vida. */
export const GRANT_STATUSES = Object.freeze([
  "pending",
  "active",
  "expired",
  "cancelled",
  "terminated",
  "replaced",
] as const);

export type GrantStatus = (typeof GRANT_STATUSES)[number];

export interface DerivedGrantState {
  readonly status: GrantStatus;
  readonly pendingReason?: string;
  readonly startsAt?: Date;
  readonly endsAt?: Date;
  readonly cancelledAt?: Date;
  readonly cancellationReason?: string;
}

/** Reglas de validacion de una garantia y de sus campos opcionales. */
export class GrantRules {
  private constructor() {}

  static parseOrigin(value: unknown): GrantOrigin {
    if (
      value === "billing" ||
      value === "manual" ||
      value === "replacement" ||
      value === "import"
    ) {
      return value;
    }
    throw GrantError.invalidOrigin();
  }

  static parseHistoricalState(value: unknown): HistoricalGrantState {
    if (value === "expired" || value === "annulled") {
      return value;
    }
    throw GrantError.invalidHistoricalState("grant historicalState must be expired or annulled");
  }

  static requireGrantId(value: unknown): GrantId {
    if (!(value instanceof GrantId)) {
      throw GrantError.invalidGrant("grant id must be a GrantId");
    }
    return value;
  }

  static requireSubject(value: unknown): WarrantySubject {
    if (!(value instanceof WarrantySubject)) {
      throw GrantError.invalidSubject("grant subject must be a WarrantySubject");
    }
    return value;
  }

  static requireCounterpartyId(value: unknown): CounterpartyId {
    if (!(value instanceof CounterpartyId)) {
      throw GrantError.invalidGrant("grant counterpartyId must be a CounterpartyId");
    }
    return value;
  }

  static requireSnapshot(value: unknown): WarrantyPolicySnapshot {
    if (!(value instanceof WarrantyPolicySnapshot)) {
      throw GrantError.invalidSnapshot("grant snapshot must be a WarrantyPolicySnapshot");
    }
    return value;
  }

  static parseRecordedAt(value: unknown): Date {
    return InstantRules.parseInstant(value, () => GrantError.invalidRecordedAt());
  }

  static optionalInstant(value: unknown, invalid: () => GrantError): Date | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    return InstantRules.parseInstant(value, invalid);
  }

  static optionalText(value: unknown, invalid: () => GrantError): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!TextRules.isNonEmptyText(value)) {
      throw invalid();
    }
    return value;
  }

  static requireActorId(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw GrantError.invalidActorId();
    }
    return value;
  }

  static requireReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw GrantError.invalidReason();
    }
    return value;
  }

  static optionalSourceFact(value: unknown): GrantSourceFact | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (!(value instanceof GrantSourceFact)) {
      throw GrantError.invalidSourceFact("grant sourceFact must be a GrantSourceFact when present");
    }
    return value;
  }

  static resolveSourceFact(
    sourceFact: GrantSourceFact | undefined,
    subject: WarrantySubject,
  ): GrantSourceFact | undefined {
    if (sourceFact === undefined) {
      return undefined;
    }
    if (subject.kind === "quantity") {
      if (sourceFact.unitId !== undefined) {
        throw GrantError.invalidSourceFact("quantity grant sourceFact cannot include a unitId");
      }
      return sourceFact;
    }
    if (subject.unitId === undefined) {
      throw GrantError.invalidSubject("unit grant requires a unitId");
    }
    return sourceFact.withUnitId(subject.unitId);
  }

  static requireEvidenceList(value: unknown): readonly EvidenceReference[] {
    if (value === undefined || value === null) {
      return Object.freeze([]);
    }
    if (!Array.isArray(value)) {
      throw GrantError.invalidEvidence();
    }
    const items: EvidenceReference[] = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (!(item instanceof EvidenceReference)) {
        throw GrantError.invalidEvidence();
      }
      if (seen.has(item.documentId)) {
        throw GrantError.duplicateEvidence(item.documentId);
      }
      seen.add(item.documentId);
      items.push(item);
    }
    return Object.freeze(items);
  }

  static requireHistoricalVerified(value: unknown): boolean {
    if (value === undefined || value === null) {
      return false;
    }
    if (typeof value !== "boolean") {
      throw GrantError.invalidHistoricalState("historicalFactVerified must be a boolean");
    }
    return value;
  }

  static parseStatus(value: unknown): GrantStatus {
    if (
      value === "pending" ||
      value === "active" ||
      value === "expired" ||
      value === "cancelled" ||
      value === "terminated" ||
      value === "replaced"
    ) {
      return value;
    }
    throw GrantError.invalidStatus();
  }

  static requireFactKey(value: unknown, field = "factKey"): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw GrantError.invalidLifecycle(`grant lifecycle ${field} must be a non-empty string`);
    }
    return value;
  }

  static requirePendingReason(value: unknown): string {
    if (!TextRules.isNonEmptyText(value)) {
      throw GrantError.pendingReasonRequired();
    }
    return value;
  }

  static optionalPendingReason(value: unknown): string | undefined {
    return GrantRules.optionalText(value, () => GrantError.invalidPendingReason());
  }

  static requireInstant(value: unknown, invalid: () => GrantError): Date {
    return InstantRules.parseInstant(value, invalid);
  }

  /**
   * Deriva estado y vigencia efectiva en un instante `at`.
   * Solo aplica hechos registrados hasta `at` (consulta historica fiel); la viga es
   * `[startsAt, endsAt)` en UTC y jamas lee el reloj ni inventa fechas.
   */
  static deriveState(
    grant: WarrantyGrant,
    lifecycle: GrantLifecycle,
    at: unknown,
  ): DerivedGrantState {
    const instant = GrantRules.requireInstant(at, () => GrantError.invalidInstant());
    const atMs = instant.getTime();
    let startsAt = grant.startsAt;
    let endsAt = grant.endsAt;
    let pendingReason: string | undefined;

    const events: readonly TimelineEvent[] = [
      ...lifecycle.dateCorrections
        .filter((correction) => correction.recordedAt.getTime() <= atMs)
        .map((fact) => ({
          at: fact.recordedAt.getTime(),
          rank: 0,
          id: fact.id,
          kind: "correction" as const,
          fact,
        })),
      ...lifecycle.activations
        .filter((fact) => fact.recordedAt.getTime() <= atMs)
        .map((fact) => ({
          at: fact.recordedAt.getTime(),
          rank: 1,
          id: fact.id,
          kind: "activation" as const,
          fact,
        })),
    ].toSorted((left, right) => compareTimelineEvents(left, right));
    for (const event of events) {
      if (event.kind === "correction") {
        startsAt = event.fact.newStartsAt;
        endsAt = event.fact.newEndsAt;
        pendingReason = undefined;
      } else if (event.fact.startsAt !== undefined) {
        startsAt = event.fact.startsAt;
        endsAt = grant.snapshot.term.endsAt(event.fact.startsAt);
        pendingReason = undefined;
      } else if (event.fact.pendingReason !== undefined) {
        pendingReason = event.fact.pendingReason;
      }
    }

    const cancellation = lifecycle.cancellation;
    if (cancellation !== null && cancellation.recordedAt.getTime() <= atMs) {
      return {
        status: "cancelled",
        ...(startsAt !== undefined ? { startsAt } : {}),
        ...(endsAt !== undefined ? { endsAt } : {}),
        cancelledAt: cancellation.recordedAt,
        cancellationReason: cancellation.reason,
      };
    }
    if (grant.historicalState === "annulled") {
      return {
        status: "cancelled",
        ...(startsAt !== undefined ? { startsAt } : {}),
        ...(endsAt !== undefined ? { endsAt } : {}),
        cancelledAt: grant.occurredAt ?? grant.recordedAt,
        cancellationReason: grant.reason ?? "historical annulled grant",
      };
    }
    const hasCorrections = lifecycle.dateCorrections.some(
      (correction) => correction.recordedAt.getTime() <= atMs,
    );
    if (grant.historicalState === "expired" && !hasCorrections) {
      return {
        status: "expired",
        ...(startsAt !== undefined ? { startsAt } : {}),
        ...(endsAt !== undefined ? { endsAt } : {}),
      };
    }
    if (startsAt === undefined || endsAt === undefined) {
      return {
        status: "pending",
        pendingReason: pendingReason ?? `startsOn ${grant.startsOn} date is unknown`,
      };
    }
    const base = {
      startsAt,
      endsAt,
    };
    if (atMs < startsAt.getTime()) {
      return {
        status: "pending",
        pendingReason: pendingReason ?? `starts at ${startsAt.toISOString()}`,
        ...base,
      };
    }
    if (atMs < endsAt.getTime()) {
      return { status: "active", ...base };
    }
    return { status: "expired", ...base };
  }
}

type TimelineEvent =
  | {
      readonly at: number;
      readonly rank: number;
      readonly id: string;
      readonly kind: "correction";
      readonly fact: GrantDateCorrection;
    }
  | {
      readonly at: number;
      readonly rank: number;
      readonly id: string;
      readonly kind: "activation";
      readonly fact: GrantActivationFact;
    };

function compareTimelineEvents(left: TimelineEvent, right: TimelineEvent): number {
  if (left.at !== right.at) return left.at - right.at;
  if (left.rank !== right.rank) return left.rank - right.rank;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}
