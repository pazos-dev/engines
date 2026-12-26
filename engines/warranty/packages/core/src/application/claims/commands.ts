import { Decimal } from "@pazos-dev/money";
import {
  ClaimError,
  ClaimExternalAuthorization,
  ClaimId,
  ClaimRules,
  CounterpartyId,
  EvidenceReference,
  EvidenceRules,
  GrantId,
  WarrantyClaim,
} from "../../domain/index.js";
import type { DerivedGrantState, EvidenceKind, WarrantyGrant } from "../../domain/index.js";
import { grantCoverageToDto, resolveCoverageState } from "../grants/index.js";
import type { GrantInvoiceSliceFact, WarrantyGrantStore } from "../grants/index.js";
import { IdempotencyError } from "../shared/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { ClaimApplicationError } from "./errors.js";
import type {
  AddClaimEvidenceInput,
  CancelClaimInput,
  ClaimCancellationGuardInput,
  ClaimDto,
  ClaimTransitionCommandInput,
  OpenClaimInput,
  RemoveClaimEvidenceInput,
} from "./dto.js";
import { claimToDto } from "./mappers.js";

export interface ClaimCommandsOptions {
  readonly idGenerator: IdGenerator;
  readonly clock: Clock;
}

const OPEN_CLAIM = "open-claim";
const START_REVIEW = "start-claim-review";
const APPROVE_CLAIM = "approve-claim";
const REJECT_CLAIM = "reject-claim";
const CANCEL_CLAIM = "cancel-claim";
const ADD_EVIDENCE = "add-claim-evidence";
const REMOVE_EVIDENCE = "remove-claim-evidence";

type TransitionTarget = "inReview" | "approved" | "rejected" | "cancelled";

/** Comandos del ciclo de vida del reclamo, su evidencia y autorizacion externa. */
export class ClaimCommands {
  readonly #store: WarrantyGrantStore;
  readonly #idGenerator: IdGenerator;
  readonly #clock: Clock;

  constructor(store: WarrantyGrantStore, options: ClaimCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
    this.#clock = options.clock;
  }

  async openClaim(input: OpenClaimInput): Promise<ClaimDto> {
    requireCommandObject(input, "openClaim");
    const grantId = GrantId.from(input.grantId);
    const counterpartyId = CounterpartyId.from(input.counterpartyId);
    const quantity = ClaimRules.requireQuantity(input.quantity);
    const description = ClaimRules.requireDescription(input.description);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const explicitOpenedAt =
      input.openedAt === undefined || input.openedAt === null
        ? undefined
        : ClaimRules.parseOpenedAt(input.openedAt);
    const explicitId = input.id === undefined ? undefined : ClaimId.from(input.id);
    const relatedClaimId =
      input.relatedClaimId === undefined || input.relatedClaimId === null
        ? undefined
        : ClaimId.from(input.relatedClaimId);
    const rawEvidence = parseEvidenceInputList(input.evidence);
    const authorization =
      input.externalAuthorization === undefined || input.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(input.externalAuthorization);
    if (
      authorization !== undefined &&
      !rawEvidence.some((item) => item.documentId === authorization.evidenceDocumentId)
    ) {
      throw ClaimError.authorizationEvidenceNotFound(authorization.evidenceDocumentId);
    }
    const fingerprint = claimFingerprint({
      ...(explicitId !== undefined ? { id: explicitId.value } : {}),
      grantId: grantId.value,
      counterpartyId: counterpartyId.value,
      quantity: normalizeDecimal(quantity.toDecimal()),
      description,
      actorId,
      openedAt: explicitOpenedAt?.toISOString() ?? null,
      relatedClaimId: relatedClaimId?.value ?? null,
      evidence: rawEvidence
        .map((item) => ({
          documentId: item.documentId,
          kind: item.kind,
          description: item.description ?? null,
          addedAt: item.addedAt?.toISOString() ?? null,
          actorId: item.actorId ?? null,
        }))
        .toSorted((left, right) => compareText(left.documentId, right.documentId)),
      externalAuthorization: authorization?.toJSON() ?? null,
    });

    return this.#runIdempotent(OPEN_CLAIM, idempotencyKey, fingerprint, async () => {
      const claimId = explicitId ?? ClaimId.from(this.#idGenerator.newId());
      const openedAt = explicitOpenedAt ?? ClaimRules.parseOpenedAt(this.#clock.now());
      const evidence = materializeEvidence(rawEvidence, openedAt, actorId);
      const grant = await this.#store.grants.findById(grantId);
      if (grant === null) {
        throw ClaimApplicationError.grantNotFound(grantId.value);
      }
      if (!grant.counterpartyId.equals(counterpartyId) && authorization === undefined) {
        throw ClaimApplicationError.counterpartyMismatch(
          grantId.value,
          grant.counterpartyId.value,
          counterpartyId.value,
        );
      }
      const lifecycle = await this.#store.lifecycle.load(grantId);
      const slices = await this.#store.lifecycle.listInvoiceSlices(grantId);
      if (grant.historicalState === "annulled" || lifecycle.cancellation !== null) {
        throw ClaimApplicationError.grantCancelled(grantId.value);
      }
      ClaimRules.requireQuantity(quantity, grant.subject.kind === "unit");
      const atOpened = resolveCoverageState(grant, lifecycle, openedAt, slices);
      if (atOpened.status === "cancelled") {
        throw ClaimApplicationError.grantCancelled(grantId.value);
      }
      if (atOpened.status === "pending") {
        throw ClaimApplicationError.grantNotActive(grantId.value, atOpened.pendingReason);
      }
      if (atOpened.status === "expired" && authorization === undefined) {
        throw ClaimApplicationError.externalAuthorizationRequired(grantId.value);
      }
      const requested = Decimal.fromDecimal(quantity.toDecimal());
      const available =
        atOpened.status === "expired"
          ? expiredAuthorizedAvailableCoverage(grant, slices, atOpened, openedAt)
          : Decimal.fromDecimal(
              grantCoverageToDto(grant, lifecycle, openedAt, slices).balance.available,
            );
      if (requested.compare(available) > 0) {
        throw ClaimApplicationError.insufficientCoverage(
          grantId.value,
          quantity.toDecimal(),
          available.toDecimal(),
        );
      }
      if (relatedClaimId !== undefined) {
        const related = await this.#store.claims.findById(relatedClaimId);
        if (related === null) {
          throw ClaimApplicationError.claimNotFound(relatedClaimId.value);
        }
      }
      const claim = WarrantyClaim.create({
        id: claimId,
        grantId,
        counterpartyId,
        quantity,
        description,
        evidence,
        status: "open",
        actorId,
        openedAt,
        version: 1,
        history: [],
        ...(relatedClaimId !== undefined ? { relatedClaimId } : {}),
        ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
        unitSubject: grant.subject.kind === "unit",
      });
      await this.#store.claims.insert(claim);
      return { resultRef: claim.id.value, result: claimToDto(claim) };
    });
  }

  async startClaimReview(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("startClaimReview", START_REVIEW, "inReview", input);
  }

  async approveClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("approveClaim", APPROVE_CLAIM, "approved", input);
  }

  async rejectClaim(input: ClaimTransitionCommandInput): Promise<ClaimDto> {
    return this.#transition("rejectClaim", REJECT_CLAIM, "rejected", input);
  }

  async cancelClaim(input: CancelClaimInput): Promise<ClaimDto> {
    requireCommandObject(input, "cancelClaim");
    const guard = parseCancellationGuard(input.cancellationGuard);
    return this.#transition("cancelClaim", CANCEL_CLAIM, "cancelled", input, guard);
  }

  async addClaimEvidence(input: AddClaimEvidenceInput): Promise<ClaimDto> {
    requireCommandObject(input, "addClaimEvidence");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const documentId = EvidenceRules.requireDocumentId(input.documentId);
    const kind = EvidenceRules.parseKind(input.kind);
    const description = EvidenceRules.optionalDescription(input.description);
    const addedAt =
      input.addedAt === undefined || input.addedAt === null
        ? undefined
        : EvidenceRules.parseAddedAt(input.addedAt);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      documentId,
      kind,
      description: description ?? null,
      actorId,
      addedAt: addedAt?.toISOString() ?? null,
    });

    return this.#runIdempotent(ADD_EVIDENCE, idempotencyKey, fingerprint, async () => {
      const current = await this.#loadForVersion(claimId, expectedVersion);
      const resolvedAddedAt = addedAt ?? this.#clock.now();
      const reference = EvidenceReference.create({
        documentId,
        kind,
        ...(description !== undefined ? { description } : {}),
        addedAt: resolvedAddedAt,
        actorId,
      });
      const updated = current.addEvidence(reference);
      await this.#store.claims.update(updated, expectedVersion, {
        kind: "evidenceAdded",
        evidence: reference,
      });
      return { resultRef: updated.id.value, result: claimToDto(updated) };
    });
  }

  async removeClaimEvidence(input: RemoveClaimEvidenceInput): Promise<ClaimDto> {
    requireCommandObject(input, "removeClaimEvidence");
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const reason = ClaimRules.requireReason(input.reason);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const documentId = EvidenceRules.requireDocumentId(input.documentId);
    const removedAt =
      input.removedAt === undefined || input.removedAt === null
        ? undefined
        : EvidenceRules.parseRemovedAt(input.removedAt);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      documentId,
      actorId,
      reason,
      removedAt: removedAt?.toISOString() ?? null,
    });

    return this.#runIdempotent(REMOVE_EVIDENCE, idempotencyKey, fingerprint, async () => {
      const current = await this.#loadForVersion(claimId, expectedVersion);
      const resolvedRemovedAt = removedAt ?? this.#clock.now();
      const updated = current.removeEvidence(documentId);
      await this.#store.claims.update(updated, expectedVersion, {
        kind: "evidenceRemoved",
        documentId,
        removedAt: resolvedRemovedAt,
        actorId,
        reason,
      });
      return { resultRef: updated.id.value, result: claimToDto(updated) };
    });
  }

  async #transition(
    command: string,
    operation: string,
    target: TransitionTarget,
    input: ClaimTransitionCommandInput,
    guard?: ClaimCancellationGuardInput | undefined,
  ): Promise<ClaimDto> {
    requireCommandObject(input, command);
    const claimId = ClaimId.from(input.claimId);
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const actorId = ClaimRules.requireActorId(input.actorId);
    const idempotencyKey = requireIdempotencyKey(input.idempotencyKey);
    const reason = ClaimRules.optionalText(input.reason, () => ClaimError.invalidReason());
    const explicitAt =
      input.at === undefined || input.at === null
        ? undefined
        : ClaimRules.parseTransitionAt(input.at);
    const authorization =
      input.externalAuthorization === undefined || input.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(input.externalAuthorization);
    const fingerprint = claimFingerprint({
      claimId: claimId.value,
      expectedVersion,
      target,
      actorId,
      reason: reason ?? null,
      at: explicitAt?.toISOString() ?? null,
      externalAuthorization: authorization?.toJSON() ?? null,
      cancellationGuard: guard ?? null,
    });

    return this.#runIdempotent(operation, idempotencyKey, fingerprint, async () => {
      const current = await this.#loadForVersion(claimId, expectedVersion);
      const at = explicitAt ?? ClaimRules.parseTransitionAt(this.#clock.now());
      const options = {
        at,
        actorId,
        ...(reason !== undefined ? { reason } : {}),
        ...(authorization !== undefined ? { externalAuthorization: authorization } : {}),
        ...(guard !== undefined ? { cancellationGuard: guard } : {}),
      };
      let updated: WarrantyClaim;
      if (target === "inReview") {
        updated = current.startReview(options);
      } else if (target === "approved") {
        updated = current.approve(options);
      } else if (target === "rejected") {
        updated = current.reject(options);
      } else {
        updated = current.cancel(options);
      }
      const transition = updated.history.at(-1);
      if (transition === undefined) {
        throw ClaimApplicationError.invalidCommand("claim transition history was not appended");
      }
      await this.#store.claims.update(updated, expectedVersion, {
        kind: "transition",
        transition,
      });
      return { resultRef: updated.id.value, result: claimToDto(updated) };
    });
  }

  async #loadForVersion(claimId: ClaimId, expectedVersion: number): Promise<WarrantyClaim> {
    const claim = await this.#store.claims.findById(claimId);
    if (claim === null) {
      throw ClaimApplicationError.claimNotFound(claimId.value);
    }
    if (claim.version !== expectedVersion) {
      throw ClaimApplicationError.claimVersionConflict(
        claimId.value,
        expectedVersion,
        claim.version,
      );
    }
    return claim;
  }

  async #runIdempotent(
    operation: string,
    key: string,
    fingerprint: string,
    work: () => Promise<{ readonly resultRef: string; readonly result: ClaimDto }>,
  ): Promise<ClaimDto> {
    return this.#store.run(this.#store.scope, async () => {
      const claim = await this.#store.idempotency.claim({
        scope: this.#store.scope.companyId,
        operation,
        key,
        fingerprint,
      });
      if (claim.status === "replayed") {
        return storedClaimResult(claim.result, operation);
      }
      const outcome = await work();
      const completed = await this.#store.idempotency.complete({
        scope: this.#store.scope.companyId,
        operation,
        key,
        claimId: claim.claimId,
        resultRef: outcome.resultRef,
        result: outcome.result,
      });
      if (!completed) {
        throw IdempotencyError.inProgress(operation);
      }
      return outcome.result;
    });
  }
}

interface RawClaimEvidence {
  readonly documentId: string;
  readonly kind: EvidenceKind;
  readonly description?: string;
  readonly addedAt?: Date;
  readonly actorId?: string;
}

function parseEvidenceInputList(value: unknown): readonly RawClaimEvidence[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw ClaimError.invalidEvidence("claim evidence must be a list");
  }
  const items: RawClaimEvidence[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isObject(item)) {
      throw ClaimError.invalidEvidence("claim evidence item must be an object");
    }
    const documentId = EvidenceRules.requireDocumentId(item.documentId);
    const kind = EvidenceRules.parseKind(item.kind);
    const description = EvidenceRules.optionalDescription(item.description);
    const addedAt =
      item.addedAt === undefined || item.addedAt === null
        ? undefined
        : EvidenceRules.parseAddedAt(item.addedAt);
    const itemActorId =
      item.actorId === undefined || item.actorId === null
        ? undefined
        : EvidenceRules.requireActorId(item.actorId);
    if (seen.has(documentId)) {
      throw ClaimError.duplicateEvidence(documentId);
    }
    seen.add(documentId);
    items.push({
      documentId,
      kind,
      ...(description !== undefined ? { description } : {}),
      ...(addedAt !== undefined ? { addedAt } : {}),
      ...(itemActorId !== undefined ? { actorId: itemActorId } : {}),
    });
  }
  return Object.freeze(items);
}

function materializeEvidence(
  items: readonly RawClaimEvidence[],
  openedAt: Date,
  actorId: string,
): readonly EvidenceReference[] {
  return Object.freeze(
    items.map((item) =>
      EvidenceReference.create({
        documentId: item.documentId,
        kind: item.kind,
        ...(item.description !== undefined ? { description: item.description } : {}),
        addedAt: item.addedAt ?? openedAt,
        actorId: item.actorId ?? actorId,
      }),
    ),
  );
}

/**
 * Cobertura historica de un reclamo tardio autorizado: para `startsOn: invoice` suma solo los
 * slices efectivamente facturados dentro de la vigencia (`occurredAt <= endsAt` efectivo y
 * `recordedAt <= openedAt`), sin reutilizar solo el bloque activo al vencimiento; una unidad cuenta
 * 1 si existe algun slice. Las garantias no-invoice usan la cantidad otorgada.
 */
function expiredAuthorizedAvailableCoverage(
  grant: WarrantyGrant,
  slices: readonly GrantInvoiceSliceFact[],
  state: DerivedGrantState,
  openedAt: Date,
): Decimal {
  if (grant.startsOn !== "invoice") {
    return Decimal.fromDecimal(grant.subject.quantity.toDecimal());
  }
  const endsAt = state.endsAt;
  if (endsAt === undefined) {
    return Decimal.fromDecimal("0");
  }
  const openedMs = openedAt.getTime();
  const endsMs = endsAt.getTime();
  const historicalSlices = slices.filter(
    (slice) => slice.recordedAt.getTime() <= openedMs && slice.occurredAt.getTime() <= endsMs,
  );
  if (grant.subject.kind === "unit") {
    return Decimal.fromDecimal(historicalSlices.length > 0 ? "1" : "0");
  }
  let total = Decimal.fromDecimal("0");
  for (const slice of historicalSlices) {
    if (slice.quantity === undefined) continue;
    total = total.add(Decimal.fromDecimal(slice.quantity.toDecimal()));
  }
  return total;
}

function parseCancellationGuard(value: unknown): ClaimCancellationGuardInput | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isObject(value)) {
    throw ClaimApplicationError.invalidCommand("cancellationGuard must be an object");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.nothingIrreversible !== "boolean" ||
    typeof record.pendingReleased !== "boolean"
  ) {
    throw ClaimApplicationError.invalidCommand(
      "cancellationGuard requires boolean nothingIrreversible and pendingReleased",
    );
  }
  return {
    nothingIrreversible: record.nothingIrreversible,
    pendingReleased: record.pendingReleased,
  };
}

function storedClaimResult(result: unknown, operation: string): ClaimDto {
  if (!isObject(result) || typeof result.id !== "string" || typeof result.status !== "string") {
    throw IdempotencyError.recordIncomplete(operation);
  }
  return JSON.parse(JSON.stringify(result)) as ClaimDto;
}

function claimFingerprint(payload: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(payload));
}

function requireCommandObject(value: unknown, command: string): void {
  if (!isObject(value)) {
    throw ClaimApplicationError.invalidCommand(`${command} input must be an object`);
  }
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw ClaimApplicationError.invalidCommand("idempotencyKey must be a non-empty string");
  }
  return value;
}

function requireExpectedVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw ClaimApplicationError.invalidCommand(
      "expectedVersion must be an integer greater than or equal to 1",
    );
  }
  return value;
}

function normalizeDecimal(text: string): string {
  const dot = text.indexOf(".");
  if (dot < 0) return text;
  const integer = text.slice(0, dot);
  const fraction = text.slice(dot + 1).replace(/0+$/, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
