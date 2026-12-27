import { ClaimId, CounterpartyId, GrantId } from "../shared/index.js";
import type { Quantity } from "../shared/index.js";
import { TextRules } from "../shared/rules/text.js";
import { EvidenceReference } from "../evidence/index.js";
import { ClaimError } from "./errors.js";
import { ClaimRules } from "./rules.js";
import type { ClaimStatus } from "./rules.js";
import { ClaimExternalAuthorization } from "./value-objects/external-authorization.js";
import { ClaimTransition } from "./value-objects/claim-transition.js";

export interface ClaimTransitionOptions {
  readonly at: unknown;
  readonly actorId: unknown;
  readonly reason?: unknown;
  readonly externalAuthorization?: unknown;
  readonly immediateExecutionConfirmed?: unknown;
  readonly cancellationGuard?: unknown;
}

export interface ClaimCancellationGuard {
  readonly nothingIrreversible: boolean;
  readonly pendingReleased: boolean;
}

export interface WarrantyClaimProps {
  readonly id: unknown;
  readonly grantId: unknown;
  readonly counterpartyId: unknown;
  readonly quantity: unknown;
  readonly description: unknown;
  readonly evidence?: unknown;
  readonly status?: unknown;
  readonly actorId: unknown;
  readonly openedAt: unknown;
  readonly closedAt?: unknown;
  readonly version?: unknown;
  readonly history?: unknown;
  readonly relatedClaimId?: unknown;
  readonly externalAuthorization?: unknown;
  readonly unitSubject?: unknown;
}

/**
 * Raiz inmutable del reclamo de garantia: sujeto por cantidad o unidad, evidencia auditada,
 * estado persistido explicito, version optimista e historial append-only de transiciones.
 * Los terminales (resolved, rejected, cancelled) no se reabren ni cambian; closedAt solo existe
 * en terminales. No lee reloj, no hace I/O y toda operacion devuelve una instancia nueva.
 */
export class WarrantyClaim {
  readonly id: ClaimId;
  readonly grantId: GrantId;
  readonly counterpartyId: CounterpartyId;
  readonly quantity: Quantity;
  readonly description: string;
  readonly evidence: readonly EvidenceReference[];
  readonly status: ClaimStatus;
  readonly actorId: string;
  readonly version: number;
  readonly history: readonly ClaimTransition[];
  readonly relatedClaimId?: ClaimId;
  readonly externalAuthorization?: ClaimExternalAuthorization;
  readonly #openedAt: Date;
  readonly #closedAt: Date | undefined;

  private constructor(args: {
    readonly id: ClaimId;
    readonly grantId: GrantId;
    readonly counterpartyId: CounterpartyId;
    readonly quantity: Quantity;
    readonly description: string;
    readonly evidence: readonly EvidenceReference[];
    readonly status: ClaimStatus;
    readonly actorId: string;
    readonly openedAt: Date;
    readonly closedAt: Date | undefined;
    readonly version: number;
    readonly history: readonly ClaimTransition[];
    readonly relatedClaimId: ClaimId | undefined;
    readonly externalAuthorization: ClaimExternalAuthorization | undefined;
  }) {
    this.id = args.id;
    this.grantId = args.grantId;
    this.counterpartyId = args.counterpartyId;
    this.quantity = args.quantity;
    this.description = args.description;
    this.evidence = args.evidence;
    this.status = args.status;
    this.actorId = args.actorId;
    this.version = args.version;
    this.history = args.history;
    if (args.relatedClaimId !== undefined) {
      this.relatedClaimId = args.relatedClaimId;
    }
    if (args.externalAuthorization !== undefined) {
      this.externalAuthorization = args.externalAuthorization;
    }
    this.#openedAt = args.openedAt;
    this.#closedAt = args.closedAt;
    Object.freeze(this);
  }

  static create(props: WarrantyClaimProps): WarrantyClaim {
    if (!isObject(props)) {
      throw ClaimError.invalidClaim("claim props must be an object");
    }
    const id = requireClaimId(props.id);
    const grantId = requireGrantId(props.grantId);
    const counterpartyId = requireCounterpartyId(props.counterpartyId);
    const unitSubject = parseOptionalBoolean(props.unitSubject, "unitSubject");
    const quantity = ClaimRules.requireQuantity(props.quantity, unitSubject);
    const description = ClaimRules.requireDescription(props.description);
    const evidence = parseEvidenceList(props.evidence);
    const status =
      props.status === undefined || props.status === null
        ? "open"
        : ClaimRules.parseStatus(props.status);
    const actorId = ClaimRules.requireActorId(props.actorId);
    const openedAt = ClaimRules.parseOpenedAt(props.openedAt);
    const closedAt = ClaimRules.optionalInstant(props.closedAt, () => ClaimError.invalidClosedAt());
    if (ClaimRules.isTerminal(status) && closedAt === undefined) {
      throw ClaimError.invalidClosedAt("terminal claim requires closedAt");
    }
    if (!ClaimRules.isTerminal(status) && closedAt !== undefined) {
      throw ClaimError.invalidClosedAt("non-terminal claim cannot have closedAt");
    }
    const version = props.version === undefined ? 1 : ClaimRules.requireVersion(props.version);
    const history = parseHistory(props.history);
    const relatedClaimId = parseOptionalClaimId(props.relatedClaimId);
    if (relatedClaimId !== undefined && relatedClaimId.equals(id)) {
      throw ClaimError.invalidClaim("claim cannot relate to itself");
    }
    const externalAuthorization =
      props.externalAuthorization === undefined || props.externalAuthorization === null
        ? undefined
        : ClaimExternalAuthorization.from(props.externalAuthorization);

    return new WarrantyClaim({
      id,
      grantId,
      counterpartyId,
      quantity,
      description,
      evidence,
      status,
      actorId,
      openedAt,
      closedAt,
      version,
      history,
      relatedClaimId,
      externalAuthorization,
    });
  }

  static rehydrate(props: WarrantyClaimProps): WarrantyClaim {
    return WarrantyClaim.create(props);
  }

  get openedAt(): Date {
    return new Date(this.#openedAt.getTime());
  }

  get closedAt(): Date | undefined {
    return this.#closedAt === undefined ? undefined : new Date(this.#closedAt.getTime());
  }

  equals(other: WarrantyClaim): boolean {
    return other instanceof WarrantyClaim && this.id.equals(other.id);
  }

  hasEvidence(documentId: string): boolean {
    return this.evidence.some((item) => item.documentId === documentId);
  }

  startReview(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("inReview", options);
  }

  approve(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("approved", options);
  }

  reject(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("rejected", options);
  }

  startExecution(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("inExecution", options);
  }

  resolve(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("resolved", options);
  }

  cancel(options: ClaimTransitionOptions): WarrantyClaim {
    return this.transition("cancelled", options);
  }

  addEvidence(reference: EvidenceReference): WarrantyClaim {
    this.assertMutable();
    if (!(reference instanceof EvidenceReference)) {
      throw ClaimError.invalidEvidence("claim evidence must be an EvidenceReference");
    }
    if (this.hasEvidence(reference.documentId)) {
      throw ClaimError.duplicateEvidence(reference.documentId);
    }
    return this.rebuild({
      evidence: parseEvidenceList([...this.evidence, reference]),
      version: this.version + 1,
    });
  }

  recordResolution(options: { readonly actorId: unknown; readonly at: unknown }): WarrantyClaim {
    if (!isObject(options)) {
      throw ClaimError.invalidClaim("claim resolution options must be an object");
    }
    this.assertMutable();
    if (
      this.status !== "open" &&
      this.status !== "inReview" &&
      this.status !== "approved" &&
      this.status !== "inExecution"
    ) {
      throw ClaimError.invalidClaim(`claim resolution cannot be revised in status ${this.status}`);
    }
    ClaimRules.requireActorId(options.actorId);
    ClaimRules.parseTransitionAt(options.at);
    return this.rebuild({ version: this.version + 1 });
  }

  recordExecution(options: {
    readonly actorId: unknown;
    readonly at: unknown;
    readonly reason?: unknown;
  }): WarrantyClaim {
    if (!isObject(options)) {
      throw ClaimError.invalidClaim("claim execution options must be an object");
    }
    this.assertMutable();
    if (this.status !== "inExecution") {
      throw ClaimError.invalidClaim(`claim execution cannot be recorded in status ${this.status}`);
    }
    ClaimRules.requireActorId(options.actorId);
    ClaimRules.parseTransitionAt(options.at);
    if (options.reason !== undefined && options.reason !== null) {
      ClaimRules.requireReason(options.reason);
    }
    return this.rebuild({ version: this.version + 1 });
  }

  removeEvidence(documentIdInput: unknown): WarrantyClaim {
    this.assertMutable();
    if (!TextRules.isNonEmptyText(documentIdInput)) {
      throw ClaimError.invalidEvidence("claim evidence documentId must be a non-empty string");
    }
    const documentId = documentIdInput;
    if (!this.hasEvidence(documentId)) {
      throw ClaimError.evidenceNotFound(documentId);
    }
    return this.rebuild({
      evidence: parseEvidenceList(this.evidence.filter((item) => item.documentId !== documentId)),
      version: this.version + 1,
    });
  }

  private transition(nextStatus: ClaimStatus, options: ClaimTransitionOptions): WarrantyClaim {
    if (!isObject(options)) {
      throw ClaimError.invalidClaim("claim transition options must be an object");
    }
    this.assertMutable();
    if (!ClaimRules.canTransition(this.status, nextStatus)) {
      throw ClaimError.invalidTransition(this.status, nextStatus);
    }
    if (this.status === "approved" && nextStatus === "resolved") {
      if (options.immediateExecutionConfirmed !== true) {
        throw ClaimError.immediateExecutionConfirmationRequired();
      }
    }
    if (this.status === "inExecution" && nextStatus === "cancelled") {
      this.assertCancellationProof(options.cancellationGuard);
    }
    const transition = ClaimTransition.create({
      previousStatus: this.status,
      newStatus: nextStatus,
      at: options.at,
      actorId: options.actorId,
      reason: options.reason,
      externalAuthorization: options.externalAuthorization,
    });
    const transitionAt = transition.at;
    const closedAt: Date | undefined = ClaimRules.isTerminal(nextStatus)
      ? transitionAt
      : this.closedAt;
    return this.rebuild({
      status: nextStatus,
      closedAt,
      version: this.version + 1,
      history: parseHistory([...this.history, transition]),
    });
  }

  private assertMutable(): void {
    if (ClaimRules.isTerminal(this.status)) {
      throw ClaimError.terminalState(this.status);
    }
  }

  private assertCancellationProof(value: unknown): void {
    if (!isObject(value)) {
      throw ClaimError.compensationRequired();
    }
    const guard = value as Record<string, unknown>;
    if (guard.nothingIrreversible !== true || guard.pendingReleased !== true) {
      throw ClaimError.compensationRequired();
    }
  }

  private rebuild(overrides: {
    readonly evidence?: readonly EvidenceReference[];
    readonly status?: ClaimStatus;
    readonly closedAt?: Date | undefined;
    readonly version?: number;
    readonly history?: readonly ClaimTransition[];
  }): WarrantyClaim {
    const closedAt =
      overrides.closedAt !== undefined
        ? overrides.closedAt
        : overrides.status !== undefined && ClaimRules.isTerminal(overrides.status)
          ? this.closedAt
          : undefined;
    return new WarrantyClaim({
      id: this.id,
      grantId: this.grantId,
      counterpartyId: this.counterpartyId,
      quantity: this.quantity,
      description: this.description,
      evidence: overrides.evidence ?? this.evidence,
      status: overrides.status ?? this.status,
      actorId: this.actorId,
      openedAt: new Date(this.#openedAt.getTime()),
      closedAt: closedAt === undefined ? undefined : new Date(closedAt.getTime()),
      version: overrides.version ?? this.version,
      history: overrides.history ?? this.history,
      relatedClaimId: this.relatedClaimId,
      externalAuthorization: this.externalAuthorization,
    });
  }
}

function requireClaimId(value: unknown): ClaimId {
  if (!(value instanceof ClaimId)) {
    throw ClaimError.invalidId();
  }
  return value;
}

function requireGrantId(value: unknown): GrantId {
  if (!(value instanceof GrantId)) {
    throw ClaimError.invalidGrantId();
  }
  return value;
}

function requireCounterpartyId(value: unknown): CounterpartyId {
  if (!(value instanceof CounterpartyId)) {
    throw ClaimError.invalidCounterpartyId();
  }
  return value;
}

function parseOptionalClaimId(value: unknown): ClaimId | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!(value instanceof ClaimId)) {
    throw ClaimError.invalidClaim("claim relatedClaimId must be a ClaimId when present");
  }
  return value;
}

function parseOptionalBoolean(value: unknown, field: string): boolean {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value !== "boolean") {
    throw ClaimError.invalidClaim(`claim ${field} must be a boolean`);
  }
  return value;
}

function parseEvidenceList(value: unknown): readonly EvidenceReference[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw ClaimError.invalidEvidence();
  }
  const items: EvidenceReference[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!(item instanceof EvidenceReference)) {
      throw ClaimError.invalidEvidence();
    }
    if (seen.has(item.documentId)) {
      throw ClaimError.duplicateEvidence(item.documentId);
    }
    seen.add(item.documentId);
    items.push(item);
  }
  return Object.freeze(items);
}

function parseHistory(value: unknown): readonly ClaimTransition[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    throw ClaimError.invalidHistory();
  }
  return Object.freeze(value.map((item) => ClaimTransition.from(item)));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
