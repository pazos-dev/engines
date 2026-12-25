import { IdempotencyError } from "../shared/index.js";
import type { Clock, IdGenerator } from "../shared/index.js";
import { GrantCommands } from "../grants/index.js";
import {
  decodeBillingWarrantyGrantRequested,
  WarrantyIntegrationError,
} from "../integration/index.js";
import type {
  BillingWarrantyFactEnvelope,
  DecodedBillingWarrantyFact,
} from "../integration/index.js";
import type {
  GrantFactOutcomeDto,
  ReturnFactOutcomeDto,
  WarrantyFactConsumeResult,
} from "./dto.js";
import {
  grantDirectionForEventKind,
  isReturnEventKind,
  mapBillingGrantInput,
  resolveBillingFactSnapshot,
} from "./host-mapping.js";
import type { InboxMessageRecord, WarrantyFactStore } from "./ports.js";

const CONSUME_OPERATION = "consume-warranty-fact";
const DEFAULT_CONSUMER = "warranty";

export interface WarrantyFactCommandsOptions {
  readonly idGenerator: IdGenerator;
  readonly clock: Clock;
  readonly consumer?: string;
}

/**
 * Consumidor de hechos de Billing: decodifica el sobre, resuelve snapshot/mapping y aplica el
 * efecto de dominio junto al registro de inbox en la misma unidad de trabajo.
 * Los errores pendientes hacen rollback (el host reintenta); los permanentes quedan clasificados.
 */
export class WarrantyFactCommands {
  readonly #store: WarrantyFactStore;
  readonly #idGenerator: IdGenerator;
  readonly #clock: Clock;
  readonly #consumer: string;

  constructor(store: WarrantyFactStore, options: WarrantyFactCommandsOptions) {
    this.#store = store;
    this.#idGenerator = options.idGenerator;
    this.#clock = options.clock;
    this.#consumer = options.consumer ?? DEFAULT_CONSUMER;
  }

  async consumeBillingFact(
    envelope: BillingWarrantyFactEnvelope,
  ): Promise<WarrantyFactConsumeResult> {
    const fact = decodeBillingWarrantyGrantRequested(envelope);
    if (fact.companyId !== this.#store.scope.companyId) {
      throw WarrantyIntegrationError.companyMismatch(fact.companyId);
    }
    return this.#store.run(this.#store.scope, async () => {
      const identity = {
        producer: fact.producer,
        consumer: this.#consumer,
        messageId: fact.messageId,
      };
      const existing = await this.#store.inbox.find(identity);
      if (existing !== null) {
        return this.#replay(existing, fact.payloadFingerprint);
      }

      const processedAt = new Date(this.#clock.now().getTime());
      let status: "processed" | "ignored";
      let result: WarrantyFactConsumeResult;
      if (isReturnEventKind(fact.eventKind)) {
        result = mapReturnOutcome(fact, fact.eventKind);
        status = "ignored";
      } else {
        if (fact.sellableId === null) {
          throw WarrantyIntegrationError.pendingSellable(fact.eventKind, fact.factId);
        }
        const direction = grantDirectionForEventKind(fact.eventKind);
        const snapshot = await resolveBillingFactSnapshot(fact, this.#store.snapshots);
        const input = mapBillingGrantInput(fact, direction, snapshot, processedAt);
        const grants = new GrantCommands(this.#store, {
          idGenerator: this.#idGenerator,
          clock: this.#clock,
        });
        const grant = await grants.registerGrant(input);
        result = mapGrantOutcome(fact, grant);
        status = "processed";
      }

      const record: InboxMessageRecord = {
        ...identity,
        topic: fact.topic,
        payloadVersion: fact.payloadVersion,
        payloadFingerprint: fact.payloadFingerprint,
        status,
        result,
        receivedAt: new Date(fact.receivedAt),
        processedAt,
      };
      const inserted = await this.#store.inbox.insert(record);
      if (inserted.status === "existing") {
        return this.#replay(inserted.record, fact.payloadFingerprint);
      }
      return result;
    });
  }

  #replay(existing: InboxMessageRecord, fingerprint: string): WarrantyFactConsumeResult {
    if (existing.payloadFingerprint !== fingerprint) {
      throw IdempotencyError.keyConflict(CONSUME_OPERATION);
    }
    return existing.result;
  }
}

function mapGrantOutcome(
  fact: DecodedBillingWarrantyFact,
  grant: {
    readonly id: string;
    readonly direction: "issued" | "received";
    readonly subject: GrantFactOutcomeDto["subject"];
    readonly occurredAt?: string;
  },
): GrantFactOutcomeDto {
  if (isReturnEventKind(fact.eventKind)) {
    throw new Error("invariant: return facts cannot create grants");
  }
  return {
    outcome: "grant",
    grantId: grant.id,
    direction: grant.direction,
    eventKind: fact.eventKind,
    factId: fact.factId,
    subject: grant.subject,
    ...(grant.occurredAt !== undefined ? { occurredAt: grant.occurredAt } : {}),
  };
}

function mapReturnOutcome(
  fact: DecodedBillingWarrantyFact,
  eventKind: "customer-return" | "supplier-return",
): ReturnFactOutcomeDto {
  return {
    outcome: "no-grant",
    reason: "return-fact",
    eventKind,
    factId: fact.factId,
    sourceDocumentId: fact.sourceDocumentId,
    sourceLineId: fact.sourceLineId,
    partyId: fact.partyId,
    sellableId: fact.sellableId,
    quantity: fact.quantity,
    unitIds: fact.unitIds,
    occurredAt: fact.occurredAt,
    tracking: fact.tracking,
    policyId: fact.policyId,
  };
}
