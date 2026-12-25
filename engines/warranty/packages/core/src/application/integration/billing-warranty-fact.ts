import { InstantRules, PolicyRules, Quantity } from "../../domain/index.js";
import { TextRules } from "../../domain/shared/rules/text.js";
import type { TrackingMode } from "../../domain/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { WarrantyIntegrationError } from "./errors.js";

export const BILLING_WARRANTY_GRANT_REQUESTED_TOPIC = "billing.warranty-grant-requested";
export const BILLING_WARRANTY_PAYLOAD_VERSION = 1;

export const BILLING_WARRANTY_EVENT_KINDS = Object.freeze([
  "product-delivery",
  "service-delivery",
  "goods-receipt",
  "customer-return",
  "supplier-return",
] as const);

export type BillingWarrantyEventKind = (typeof BILLING_WARRANTY_EVENT_KINDS)[number];

export type BillingWarrantyFactKey = "deliveryId" | "receiptId" | "returnId";

/** Sobre durable del mensaje tal como lo entrega el coordinador del host (docs/outbox-inbox.md). */
export interface BillingWarrantyFactEnvelope {
  readonly companyId: string;
  readonly producer: string;
  readonly messageId: string;
  readonly topic: string;
  readonly aggregateId?: string | null;
  readonly idempotencyKey?: string | null;
  readonly payloadVersion: number;
  readonly payload: unknown;
  readonly correlationId?: string | null;
  readonly causationId?: string | null;
  readonly receivedAt: string;
}

/** Hecho v1 ya validado y normalizado, sin construir todavia entidades de garantia. */
export interface DecodedBillingWarrantyFact {
  readonly companyId: string;
  readonly producer: string;
  readonly messageId: string;
  readonly topic: typeof BILLING_WARRANTY_GRANT_REQUESTED_TOPIC;
  readonly aggregateId?: string;
  readonly idempotencyKey?: string;
  readonly payloadVersion: typeof BILLING_WARRANTY_PAYLOAD_VERSION;
  readonly correlationId?: string;
  readonly causationId?: string;
  readonly receivedAt: string;
  readonly eventKind: BillingWarrantyEventKind;
  readonly factKey: BillingWarrantyFactKey;
  readonly factId: string;
  readonly sourceDocumentId: string | null;
  readonly sourceLineId: string | null;
  readonly partyId: string | null;
  readonly sellableId: string | null;
  readonly quantity: string;
  readonly unitIds: readonly string[];
  readonly occurredAt: string | null;
  readonly tracking: TrackingMode;
  readonly policyId: string | null;
  readonly policyVersion: number | null;
  readonly warrantyPolicy: Readonly<Record<string, unknown>>;
  readonly payloadFingerprint: string;
}

/** Decodifica y valida `billing.warranty-grant-requested` payloadVersion 1 sin tocar red ni DB. */
export function decodeBillingWarrantyGrantRequested(envelope: unknown): DecodedBillingWarrantyFact {
  if (!isObject(envelope)) {
    throw WarrantyIntegrationError.invalidEnvelope("envelope must be an object");
  }
  const companyId = requireEnvelopeText(envelope.companyId, "companyId");
  const producer = requireEnvelopeText(envelope.producer, "producer");
  const messageId = requireEnvelopeText(envelope.messageId, "messageId");
  const topic = envelope.topic;
  if (!TextRules.isNonEmptyText(topic)) {
    throw WarrantyIntegrationError.invalidEnvelope("topic must be a non-empty string");
  }
  if (topic !== BILLING_WARRANTY_GRANT_REQUESTED_TOPIC) {
    throw WarrantyIntegrationError.unsupportedTopic(topic);
  }
  const envelopeVersion = requirePositiveInteger(envelope.payloadVersion, "payloadVersion");
  if (envelopeVersion !== BILLING_WARRANTY_PAYLOAD_VERSION) {
    throw WarrantyIntegrationError.unsupportedPayloadVersion(envelopeVersion);
  }
  const receivedAt = parseEnvelopeInstant(envelope.receivedAt, "receivedAt");
  const aggregateId = optionalEnvelopeText(envelope.aggregateId, "aggregateId");
  const idempotencyKey = optionalEnvelopeText(envelope.idempotencyKey, "idempotencyKey");
  const correlationId = optionalEnvelopeText(envelope.correlationId, "correlationId");
  const causationId = optionalEnvelopeText(envelope.causationId, "causationId");

  if (!isObject(envelope.payload)) {
    throw WarrantyIntegrationError.invalidPayload("payload must be an object");
  }
  const payload = cloneJson(
    envelope.payload,
    (detail) => WarrantyIntegrationError.invalidPayload(detail),
    "payload",
  ) as Readonly<Record<string, unknown>>;
  if (!("payloadVersion" in payload)) {
    throw WarrantyIntegrationError.invalidPayload("payload.payloadVersion is required");
  }
  const payloadVersion = requirePositiveInteger(
    payload.payloadVersion,
    "payload.payloadVersion",
    (detail) => WarrantyIntegrationError.invalidPayload(detail),
  );
  if (payloadVersion !== BILLING_WARRANTY_PAYLOAD_VERSION) {
    throw WarrantyIntegrationError.unsupportedPayloadVersion(payloadVersion);
  }

  const eventKind = requireEventKind(payload.eventKind);
  const factKey = factKeyFor(eventKind);
  const factId = requireEnvelopeText(payload[factKey], factKey, (detail) =>
    WarrantyIntegrationError.invalidPayload(detail),
  );
  const sourceDocumentId = optionalNullableText(payload.sourceDocumentId, "sourceDocumentId");
  const sourceLineId = optionalNullableText(payload.sourceLineId, "sourceLineId");
  const partyId = optionalNullableText(payload.partyId, "partyId");
  const sellableId = optionalNullableText(payload.sellableId, "sellableId");
  const quantity = parseQuantity(payload.quantity);
  const policy = parsePolicy(payload.warrantyPolicy);
  const unitIds = parseUnitIds(payload.unitIds, policy.tracking, quantity);
  const occurredAt = parseOptionalInstant(payload.occurredAt);

  return Object.freeze({
    companyId,
    producer,
    messageId,
    topic: BILLING_WARRANTY_GRANT_REQUESTED_TOPIC,
    ...(aggregateId !== undefined ? { aggregateId } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    payloadVersion: BILLING_WARRANTY_PAYLOAD_VERSION,
    ...(correlationId !== undefined ? { correlationId } : {}),
    ...(causationId !== undefined ? { causationId } : {}),
    receivedAt,
    eventKind,
    factKey,
    factId,
    sourceDocumentId,
    sourceLineId,
    partyId,
    sellableId,
    quantity: quantity.toDecimal(),
    unitIds,
    occurredAt,
    tracking: policy.tracking,
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    warrantyPolicy: policy.raw,
    payloadFingerprint: sha256Hex(canonicalJson(payload)),
  });
}

function requireEventKind(value: unknown): BillingWarrantyEventKind {
  if (isEventKind(value)) {
    return value;
  }
  throw WarrantyIntegrationError.unsupportedEventKind(value);
}

function isEventKind(value: unknown): value is BillingWarrantyEventKind {
  return (
    value === "product-delivery" ||
    value === "service-delivery" ||
    value === "goods-receipt" ||
    value === "customer-return" ||
    value === "supplier-return"
  );
}

function factKeyFor(kind: BillingWarrantyEventKind): BillingWarrantyFactKey {
  if (kind === "goods-receipt") return "receiptId";
  if (kind === "customer-return" || kind === "supplier-return") return "returnId";
  return "deliveryId";
}

function parseQuantity(value: unknown): Quantity {
  if (typeof value !== "string") {
    throw WarrantyIntegrationError.invalidPayload("quantity must be a decimal string");
  }
  try {
    return Quantity.fromDecimal(value);
  } catch (error) {
    throw WarrantyIntegrationError.invalidPayload(
      `quantity must be a positive exact decimal string: ${errorMessage(error)}`,
    );
  }
}

function parsePolicy(value: unknown): {
  readonly tracking: TrackingMode;
  readonly policyId: string | null;
  readonly policyVersion: number | null;
  readonly raw: Readonly<Record<string, unknown>>;
} {
  if (!isObject(value)) {
    throw WarrantyIntegrationError.invalidPayload("warrantyPolicy must be an object");
  }
  let tracking: TrackingMode;
  try {
    tracking = PolicyRules.parseTrackingMode(value.tracking);
  } catch (error) {
    throw WarrantyIntegrationError.invalidPayload(
      `warrantyPolicy tracking must be quantity or unit: ${errorMessage(error)}`,
    );
  }
  const raw = cloneJson(
    value,
    (detail) => WarrantyIntegrationError.invalidPayload(detail),
    "warrantyPolicy",
  ) as Readonly<Record<string, unknown>>;
  const policyId = optionalNullableText(raw.policyId, "warrantyPolicy.policyId");
  let policyVersion: number | null = null;
  if (raw.policyVersion !== undefined && raw.policyVersion !== null) {
    policyVersion = requirePositiveInteger(
      raw.policyVersion,
      "warrantyPolicy.policyVersion",
      (detail) => WarrantyIntegrationError.invalidPayload(detail),
    );
  }
  return { tracking, policyId, policyVersion, raw };
}

function parseUnitIds(
  value: unknown,
  tracking: TrackingMode,
  quantity: Quantity,
): readonly string[] {
  const unitIds: string[] = [];
  if (value !== undefined && value !== null) {
    if (!Array.isArray(value)) {
      throw WarrantyIntegrationError.invalidPayload("unitIds must be an array");
    }
    for (const entry of value) {
      if (!TextRules.isNonEmptyText(entry)) {
        throw WarrantyIntegrationError.invalidPayload("unitIds must contain non-empty strings");
      }
      unitIds.push(entry);
    }
    if (new Set(unitIds).size !== unitIds.length) {
      throw WarrantyIntegrationError.invalidPayload("unitIds must not contain duplicates");
    }
  }
  if (tracking === "unit") {
    if (unitIds.length !== 1) {
      throw WarrantyIntegrationError.invalidPayload(
        "unit tracking messages must carry exactly one unitId",
      );
    }
    if (!quantity.isOne) {
      throw WarrantyIntegrationError.invalidPayload("unit tracking messages must carry quantity 1");
    }
  } else if (unitIds.length > 0) {
    throw WarrantyIntegrationError.invalidPayload(
      "unitIds are only allowed for unit tracking messages",
    );
  }
  return Object.freeze(unitIds);
}

function parseOptionalInstant(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  try {
    return InstantRules.parseInstant(value, () =>
      WarrantyIntegrationError.invalidPayload("occurredAt must be an ISO UTC instant or null"),
    ).toISOString();
  } catch (error) {
    if (error instanceof WarrantyIntegrationError) throw error;
    throw WarrantyIntegrationError.invalidPayload("occurredAt must be an ISO UTC instant or null");
  }
}

function parseEnvelopeInstant(value: unknown, field: string): string {
  try {
    return InstantRules.parseInstant(value, () =>
      WarrantyIntegrationError.invalidEnvelope(`${field} must be an ISO UTC instant`),
    ).toISOString();
  } catch (error) {
    if (error instanceof WarrantyIntegrationError) throw error;
    throw WarrantyIntegrationError.invalidEnvelope(`${field} must be an ISO UTC instant`);
  }
}

function requireEnvelopeText(
  value: unknown,
  field: string,
  invalid: (detail: string) => WarrantyIntegrationError = (detail) =>
    WarrantyIntegrationError.invalidEnvelope(detail),
): string {
  if (!TextRules.isNonEmptyText(value)) {
    throw invalid(`${field} must be a non-empty string`);
  }
  return value;
}

function optionalEnvelopeText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requireEnvelopeText(value, field);
}

function optionalNullableText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (!TextRules.isNonEmptyText(value)) {
    throw WarrantyIntegrationError.invalidPayload(`${field} must be a non-empty string or null`);
  }
  return value;
}

function requirePositiveInteger(
  value: unknown,
  field: string,
  invalid: (detail: string) => WarrantyIntegrationError = (detail) =>
    WarrantyIntegrationError.invalidEnvelope(detail),
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw invalid(`${field} must be a positive integer`);
  }
  return value;
}

function cloneJson(
  value: unknown,
  invalid: (detail: string) => WarrantyIntegrationError,
  path: string,
): unknown {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw invalid(`${path} must contain finite numbers`);
    return value;
  }
  if (Array.isArray(value)) {
    return Object.freeze(
      value.map((entry, index) => cloneJson(entry, invalid, `${path}[${index}]`)),
    );
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw invalid(`${path} must contain plain JSON values`);
    }
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      const entry = source[key];
      if (entry === undefined) throw invalid(`${path}.${key} cannot be undefined`);
      out[key] = cloneJson(entry, invalid, `${path}.${key}`);
    }
    return Object.freeze(out);
  }
  throw invalid(`${path} must contain JSON values`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
