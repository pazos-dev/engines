import {
  CounterpartyId,
  DirectionRules,
  EvidenceReference,
  EvidenceRules,
  GrantError,
  GrantId,
  GrantRules,
  GrantSourceFact,
  PhysicalReference,
  PolicyCoverage,
  PolicyError,
  PolicyId,
  PolicyRules,
  Quantity,
  SellableId,
  Term,
  UnitId,
  WarrantyGrant,
  WarrantyPolicySnapshot,
  WarrantySubject,
} from "../../domain/index.js";
import type { Direction, TrackingMode } from "../../domain/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";
import { IdempotencyError } from "../shared/index.js";
import { GrantApplicationError } from "./errors.js";
import { grantFingerprint, grantFingerprintMatchesExisting } from "./fingerprint.js";
import { buildGrantRegisteredEvent } from "./grant-events.js";
import { grantToDto } from "./mappers.js";
import type { GrantDateCorrectionGuard, WarrantyGrantStore } from "./ports.js";
import { runActivateGrant, runCancelGrant, runCorrectGrantDates } from "./lifecycle-commands.js";
import type { GrantLifecycleCommandOptions } from "./lifecycle-commands.js";
import { runActivateFromActivationFact, runActivateFromInvoiceFact } from "./fact-contracts.js";
import type {
  ActivationGrantFactInput,
  ActivateGrantInput,
  AddGrantEvidenceInput,
  CancelGrantInput,
  CorrectGrantDatesInput,
  GrantCoverageDto,
  GrantDto,
  ImportGrantInput,
  InvoiceGrantFactInput,
  RegisterCustomGrantInput,
  RegisterGrantInput,
  RegisterManualGrantInput,
  RemoveGrantEvidenceInput,
} from "./dto.js";

export interface GrantCommandsOptions {
  readonly idGenerator: IdGenerator;
  readonly clock: Clock;
  /** Extension T10.10+: bloquea correcciones con reclamos/ejecuciones incompatibles. */
  readonly correctionGuard?: GrantDateCorrectionGuard;
}

type SnapshotPlan =
  | {
      readonly kind: "policy";
      readonly policyId: PolicyId;
      readonly policyVersion: number;
      readonly tracking: TrackingMode;
    }
  | { readonly kind: "custom"; readonly value: Record<string, unknown> }
  | { readonly kind: "snapshot"; readonly value: unknown };

/** Comandos de alta de garantias, origen facturable/manual/import y evidencia asociada. */
export class GrantCommands {
  readonly #store: WarrantyGrantStore;
  readonly #idGenerator: IdGenerator;
  readonly #clock: Clock;
  readonly #correctionGuard: GrantDateCorrectionGuard | undefined;

  constructor(store: WarrantyGrantStore, options: GrantCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
    this.#clock = options.clock;
    this.#correctionGuard = options.correctionGuard;
  }

  async registerGrant(input: RegisterGrantInput): Promise<GrantDto> {
    requireCommandObject(input, "registerGrant");
    const direction = DirectionRules.parse(input.direction);
    const subject = toSubject(input.subject);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const plan = parseSnapshotInput(input.snapshot);
    const sourceFact = toSourceFact(input.sourceFact);
    const evidence = toEvidenceList(input.evidence);
    const includeId = input.id !== undefined;
    const id = GrantId.from(input.id === undefined ? this.#idGenerator.newId() : input.id);

    return this.#store.run(this.#store.scope, async () => {
      const snapshot = await this.#resolveSnapshot(plan, direction, input.actorId, input.reason);
      const grant = WarrantyGrant.create({
        id,
        direction,
        subject,
        counterpartyId,
        snapshot,
        origin: "billing",
        recordedAt: input.recordedAt ?? this.#clock.now(),
        occurredAt: input.occurredAt,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        sourceFact,
        actorId: input.actorId,
        reason: input.reason,
        evidence,
      });
      const fingerprint = grantFingerprint(grant, { includeId });
      const inserted = await this.#store.grants.insert(grant, fingerprint);
      if (
        inserted.status === "existing" &&
        !grantFingerprintMatchesExisting(inserted.registrationFingerprint, inserted.grant, grant, {
          includeId,
        })
      ) {
        throw IdempotencyError.keyConflict("register-grant");
      }
      if (inserted.status === "created") {
        await this.#store.outbox.enqueue(buildGrantRegisteredEvent(inserted.grant));
      }
      return grantToDto(inserted.grant);
    });
  }

  async registerManualGrant(input: RegisterManualGrantInput): Promise<GrantDto> {
    requireCommandObject(input, "registerManualGrant");
    const direction = DirectionRules.parse(input.direction);
    const subject = toSubject(input.subject);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const plan = parseSnapshotInput(input.snapshot);
    if (plan.kind !== "policy") {
      throw GrantApplicationError.invalidCommand(
        "registerManualGrant requires a policy snapshot reference; use registerCustomGrant",
      );
    }
    const actorId = GrantRules.requireActorId(input.actorId);
    const reason = GrantRules.requireReason(input.reason);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const sourceFact = toSourceFact(input.sourceFact);
    const evidence = toEvidenceList(input.evidence);
    const idProvided = input.id !== undefined;
    const id = GrantId.from(input.id === undefined ? this.#idGenerator.newId() : input.id);

    return this.#executeWithIdempotency({
      operation: "register-manual-grant",
      key: idempotencyKey,
      id,
      idProvided,
      plan,
      direction,
      subject,
      counterpartyId,
      origin: "manual",
      actorId,
      reason,
      sourceFact,
      evidence,
      input,
    });
  }

  async registerCustomGrant(input: RegisterCustomGrantInput): Promise<GrantDto> {
    requireCommandObject(input, "registerCustomGrant");
    const direction = DirectionRules.parse(input.direction);
    const subject = toSubject(input.subject);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const plan = parseSnapshotInput(input.snapshot);
    if (plan.kind !== "custom") {
      throw GrantApplicationError.invalidCommand(
        "registerCustomGrant requires a custom snapshot; use registerManualGrant for a policy",
      );
    }
    const actorId = GrantRules.requireActorId(input.actorId);
    const reason = GrantRules.requireReason(input.reason);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const sourceFact = toSourceFact(input.sourceFact);
    const evidence = toEvidenceList(input.evidence);
    const idProvided = input.id !== undefined;
    const id = GrantId.from(input.id === undefined ? this.#idGenerator.newId() : input.id);

    return this.#executeWithIdempotency({
      operation: "register-custom-grant",
      key: idempotencyKey,
      id,
      idProvided,
      plan,
      direction,
      subject,
      counterpartyId,
      origin: "manual",
      actorId,
      reason,
      sourceFact,
      evidence,
      input,
    });
  }

  async importGrant(input: ImportGrantInput): Promise<GrantDto> {
    requireCommandObject(input, "importGrant");
    const direction = DirectionRules.parse(input.direction);
    const subject = toSubject(input.subject);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const plan = parseSnapshotInput(input.snapshot);
    const actorId = GrantRules.requireActorId(input.actorId);
    const reason = GrantRules.requireReason(input.reason);
    const sourceFact = toSourceFact(input.sourceFact);
    const evidence = toEvidenceList(input.evidence);
    const includeId = input.id !== undefined;
    const id = GrantId.from(input.id === undefined ? this.#idGenerator.newId() : input.id);

    return this.#store.run(this.#store.scope, async () => {
      const snapshot = await this.#resolveSnapshot(plan, direction, actorId, reason);
      const grant = WarrantyGrant.create({
        id,
        direction,
        subject,
        counterpartyId,
        snapshot,
        origin: "import",
        recordedAt: input.recordedAt ?? this.#clock.now(),
        occurredAt: input.occurredAt,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        sourceFact,
        actorId,
        reason,
        historicalState: input.historicalState,
        historicalFactVerified: input.historicalFactVerified,
        evidence,
      });
      const fingerprint = grantFingerprint(grant, { includeId });
      const inserted = await this.#store.grants.insert(grant, fingerprint);
      if (
        inserted.status === "existing" &&
        !grantFingerprintMatchesExisting(inserted.registrationFingerprint, inserted.grant, grant, {
          includeId,
        })
      ) {
        throw IdempotencyError.keyConflict("import-grant");
      }
      if (inserted.status === "created") {
        await this.#store.outbox.enqueue(buildGrantRegisteredEvent(inserted.grant));
      }
      return grantToDto(inserted.grant);
    });
  }

  async addEvidence(input: AddGrantEvidenceInput): Promise<GrantDto> {
    requireCommandObject(input, "addEvidence");
    const grantId = GrantId.from(input.grantId);
    const reference = EvidenceReference.create({
      documentId: input.documentId,
      kind: input.kind,
      description: input.description,
      addedAt: input.addedAt ?? this.#clock.now(),
      actorId: input.actorId,
    });
    return this.#store.run(this.#store.scope, async () => {
      const updated = await this.#store.grants.addEvidence(grantId, reference);
      return grantToDto(updated);
    });
  }

  async removeEvidence(input: RemoveGrantEvidenceInput): Promise<GrantDto> {
    requireCommandObject(input, "removeEvidence");
    const grantId = GrantId.from(input.grantId);
    const documentId = EvidenceRules.requireDocumentId(input.documentId);
    const actorId = EvidenceRules.requireActorId(input.actorId);
    const reason = EvidenceRules.requireRemovalReason(input.reason);
    const removedAt = EvidenceRules.parseRemovedAt(input.removedAt ?? this.#clock.now());
    return this.#store.run(this.#store.scope, async () => {
      const updated = await this.#store.grants.removeEvidence(grantId, {
        documentId,
        removedAt,
        actorId,
        reason,
      });
      return grantToDto(updated);
    });
  }

  async activateGrant(input: ActivateGrantInput): Promise<GrantCoverageDto> {
    return runActivateGrant(this.#store, this.#lifecycleOptions(), input);
  }

  async activateFromInvoiceFact(input: InvoiceGrantFactInput): Promise<GrantCoverageDto> {
    return runActivateFromInvoiceFact(this.#store, this.#lifecycleOptions(), input);
  }

  async activateFromActivationFact(input: ActivationGrantFactInput): Promise<GrantCoverageDto> {
    return runActivateFromActivationFact(this.#store, this.#lifecycleOptions(), input);
  }

  async correctGrantDates(input: CorrectGrantDatesInput): Promise<GrantCoverageDto> {
    return runCorrectGrantDates(this.#store, this.#lifecycleOptions(), input);
  }

  async cancelGrant(input: CancelGrantInput): Promise<GrantCoverageDto> {
    return runCancelGrant(this.#store, this.#lifecycleOptions(), input);
  }

  #lifecycleOptions(): GrantLifecycleCommandOptions {
    return {
      idGenerator: this.#idGenerator,
      clock: this.#clock,
      ...(this.#correctionGuard !== undefined ? { correctionGuard: this.#correctionGuard } : {}),
    };
  }

  async #executeWithIdempotency(args: {
    readonly operation: string;
    readonly key: string;
    readonly id: GrantId;
    readonly idProvided: boolean;
    readonly plan: SnapshotPlan;
    readonly direction: Direction;
    readonly subject: WarrantySubject;
    readonly counterpartyId: CounterpartyId;
    readonly origin: "manual";
    readonly actorId: string;
    readonly reason: string;
    readonly sourceFact: GrantSourceFact | undefined;
    readonly evidence: readonly EvidenceReference[];
    readonly input: {
      readonly recordedAt?: string;
      readonly occurredAt?: string | null;
      readonly startsAt?: string | null;
      readonly endsAt?: string | null;
    };
  }): Promise<GrantDto> {
    return this.#store.run(this.#store.scope, async () => {
      const snapshot = await this.#resolveSnapshot(
        args.plan,
        args.direction,
        args.actorId,
        args.reason,
      );
      const grant = WarrantyGrant.create({
        id: args.id,
        direction: args.direction,
        subject: args.subject,
        counterpartyId: args.counterpartyId,
        snapshot,
        origin: args.origin,
        recordedAt: args.input.recordedAt ?? this.#clock.now(),
        occurredAt: args.input.occurredAt,
        startsAt: args.input.startsAt,
        endsAt: args.input.endsAt,
        sourceFact: args.sourceFact,
        actorId: args.actorId,
        reason: args.reason,
        evidence: args.evidence,
      });
      const fingerprint = grantFingerprint(grant, { includeId: args.idProvided });
      const legacyFingerprint = grantFingerprint(grant, {
        includeId: args.idProvided,
        legacySnapshot: true,
      });
      const scope = this.#store.scope.companyId;
      let claim;
      try {
        claim = await this.#store.idempotency.claim({
          scope,
          operation: args.operation,
          key: args.key,
          fingerprint,
        });
      } catch (error) {
        if (
          legacyFingerprint === fingerprint ||
          !(error instanceof IdempotencyError) ||
          error.code !== "IDEMPOTENCY_KEY_CONFLICT"
        ) {
          throw error;
        }
        claim = await this.#store.idempotency.claim({
          scope,
          operation: args.operation,
          key: args.key,
          fingerprint: legacyFingerprint,
        });
      }
      if (claim.status === "replayed") {
        if (claim.resultRef === null || claim.resultRef.length === 0) {
          throw IdempotencyError.recordIncomplete(args.operation);
        }
        const stored = await this.#store.grants.findById(GrantId.from(claim.resultRef));
        if (stored === null) {
          throw IdempotencyError.recordIncomplete(args.operation);
        }
        return grantToDto(stored);
      }
      const inserted = await this.#store.grants.insert(grant, fingerprint);
      if (
        inserted.status === "existing" &&
        !grantFingerprintMatchesExisting(inserted.registrationFingerprint, inserted.grant, grant, {
          includeId: args.idProvided,
        })
      ) {
        throw IdempotencyError.keyConflict(args.operation);
      }
      if (inserted.status === "created") {
        await this.#store.outbox.enqueue(buildGrantRegisteredEvent(inserted.grant));
      }
      const completed = await this.#store.idempotency.complete({
        scope,
        operation: args.operation,
        key: args.key,
        claimId: claim.claimId,
        resultRef: inserted.grant.id.value,
      });
      if (!completed) {
        throw IdempotencyError.inProgress(args.operation);
      }
      return grantToDto(inserted.grant);
    });
  }

  async #resolveSnapshot(
    plan: SnapshotPlan,
    direction: Direction,
    actorId: unknown,
    reason: unknown,
  ): Promise<WarrantyPolicySnapshot> {
    if (plan.kind === "policy") {
      const snapshot = await this.#store.snapshots.findByVersion(
        plan.policyId,
        plan.policyVersion,
        plan.tracking,
      );
      if (snapshot === null) {
        throw GrantApplicationError.snapshotNotFound(
          plan.policyId.value,
          plan.policyVersion,
          plan.tracking,
        );
      }
      return snapshot;
    }
    if (plan.kind === "snapshot") {
      return WarrantyPolicySnapshot.fromJSON(plan.value);
    }
    const customActor = GrantRules.requireActorId(actorId);
    const customReason = GrantRules.requireReason(reason);
    return buildCustomSnapshot(plan.value, direction, customActor, customReason);
  }
}

function buildCustomSnapshot(
  value: Record<string, unknown>,
  direction: Direction,
  actorId: string,
  reason: string,
): WarrantyPolicySnapshot {
  return WarrantyPolicySnapshot.custom({
    name: value.name,
    description: value.description,
    startsOn: value.startsOn,
    direction,
    term: toTerm(value.term),
    coverage: toCoverage(value.coverage),
    replacementPolicy: value.replacementPolicy,
    tracking: value.tracking,
    actorId,
    reason,
  });
}

function parseSnapshotInput(value: unknown): SnapshotPlan {
  if (!isObject(value)) {
    throw GrantApplicationError.invalidCommand("snapshot must be an object");
  }
  const record = value as Record<string, unknown>;
  if (record.source === "policy") {
    return {
      kind: "policy",
      policyId: PolicyId.from(record.policyId),
      policyVersion: PolicyRules.requireVersion(record.policyVersion),
      tracking: PolicyRules.parseTrackingMode(record.tracking),
    };
  }
  if (record.source === "custom") {
    return { kind: "custom", value: record };
  }
  if (record.source === "snapshot") {
    return { kind: "snapshot", value: record.snapshot };
  }
  throw GrantApplicationError.invalidCommand("snapshot source must be policy, custom or snapshot");
}

function toSubject(value: unknown): WarrantySubject {
  if (!isObject(value)) {
    throw GrantError.invalidSubject("subject must be an object");
  }
  const record = value as Record<string, unknown>;
  const sellableId = SellableId.from(record.sellableId);
  const physicalReferences = toPhysicalReferences(record.physicalReferences);
  if (record.kind === "quantity") {
    if (typeof record.quantity !== "string") {
      throw GrantError.invalidSubject("quantity subject requires a decimal quantity string");
    }
    return WarrantySubject.quantity({
      sellableId,
      quantity: Quantity.fromDecimal(record.quantity),
      physicalReferences,
    });
  }
  if (record.kind === "unit") {
    if (record.quantity !== undefined) {
      if (typeof record.quantity !== "string") {
        throw GrantError.invalidSubject("unit subject has an implicit quantity of one");
      }
      const supplied = Quantity.fromDecimal(record.quantity);
      if (!supplied.isOne) {
        throw GrantError.invalidSubject("unit subject has an implicit quantity of one");
      }
    }
    return WarrantySubject.unit({
      sellableId,
      unitId: UnitId.from(record.unitId),
      physicalReferences,
    });
  }
  throw GrantError.invalidSubject("subject kind must be quantity or unit");
}

function toPhysicalReferences(value: unknown): readonly PhysicalReference[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw GrantError.invalidSubject("subject physicalReferences must be a list");
  }
  return value.map((item) => PhysicalReference.from(item));
}

function toSourceFact(value: unknown): GrantSourceFact | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isObject(value)) {
    throw GrantError.invalidSourceFact("source fact must be an object");
  }
  const record = value as Record<string, unknown>;
  return GrantSourceFact.create({
    producer: record.producer,
    factKind: record.factKind,
    factId: record.factId,
    ...(record.sourceDocumentId !== undefined ? { sourceDocumentId: record.sourceDocumentId } : {}),
    ...(record.sourceLineId !== undefined ? { sourceLineId: record.sourceLineId } : {}),
    ...(record.unitId !== undefined ? { unitId: record.unitId } : {}),
  });
}

function toEvidenceList(value: unknown): readonly EvidenceReference[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw GrantError.invalidEvidence();
  }
  return value.map((item) => EvidenceReference.from(item));
}

function toTerm(value: unknown): Term {
  if (!isObject(value)) {
    throw PolicyError.invalidTerm("policy term must be an object with length and unit");
  }
  const record = value as Record<string, unknown>;
  return new Term(record.length, record.unit);
}

function toCoverage(value: unknown): PolicyCoverage {
  if (!isObject(value)) {
    throw PolicyError.invalidCoverage();
  }
  const record = value as Record<string, unknown>;
  const description = typeof record.description === "string" ? record.description : "";
  return new PolicyCoverage({
    description,
    ...(record.inclusions !== undefined
      ? { inclusions: stringItems(record.inclusions, "inclusions") }
      : {}),
    ...(record.exclusions !== undefined
      ? { exclusions: stringItems(record.exclusions, "exclusions") }
      : {}),
  });
}

function stringItems(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw PolicyError.invalidCoverage(`coverage ${field} must be a list of non-empty strings`);
  }
  return value.map((item) => {
    if (typeof item !== "string") {
      throw PolicyError.invalidCoverage(`coverage ${field} must contain non-empty strings`);
    }
    return item;
  });
}

function requireCommandObject(value: unknown, command: string): void {
  if (!isObject(value)) {
    throw GrantApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw GrantApplicationError.invalidCommand("idempotencyKey must be a non-empty string");
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
