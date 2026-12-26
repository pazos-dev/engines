export const FIXED_NOW_ISO = "2026-06-15T12:00:00.000Z";
export const FIXED_CLOCK = Object.freeze({ now: () => new Date("2026-06-15T12:00:00.000Z") });
export const QUERY_AT_ISO = "2026-06-16T00:00:00.000Z";
export const BENCH_ACTOR_ID = "bench-actor";

export function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${String(next)}`;
    },
  };
}

/** Snapshot completo con la forma real que viaja en el extra opaco de Billing. */
export function completePolicySnapshot(overrides = {}) {
  return {
    policyId: "bench-pol-qty",
    policyVersion: 1,
    schemaVersion: 1,
    name: "Bench policy",
    description: "Cobertura sintetica",
    direction: "issued",
    startsOn: "delivery",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Cobertura sintetica",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    tracking: "quantity",
    ...overrides,
  };
}

/**
 * Arma un sobre v1 de billing.warranty-grant-requested con la forma real del contrato,
 * replicando el payload sin importar el motor Billing.
 */
export function billingFactSpec({ companyId, prefix, index }) {
  const mod = index % 4;
  let payload;
  let expectedOutcome;
  if (mod === 0) {
    payload = {
      payloadVersion: 1,
      eventKind: "product-delivery",
      sourceDocumentId: `sale-${prefix}-${String(index)}`,
      sourceLineId: "l1",
      partyId: "party-1",
      sellableId: "prod-1",
      quantity: "2",
      warrantyPolicy: completePolicySnapshot({
        policyId: "bench-pol-qty",
        tracking: "quantity",
        direction: "issued",
        startsOn: "delivery",
      }),
      occurredAt: "2026-04-01T10:00:00.000Z",
      deliveryId: `del-${prefix}-${String(index)}`,
    };
    expectedOutcome = "grant";
  } else if (mod === 1) {
    payload = {
      payloadVersion: 1,
      eventKind: "product-delivery",
      sourceDocumentId: `sale-unit-${prefix}-${String(index)}`,
      sourceLineId: "l1",
      partyId: "party-1",
      sellableId: "prod-1",
      quantity: "1",
      unitIds: [`unit-${prefix}-${String(index)}`],
      warrantyPolicy: completePolicySnapshot({
        policyId: "bench-pol-unit",
        tracking: "unit",
        direction: "issued",
        startsOn: "delivery",
      }),
      occurredAt: "2026-04-02T10:00:00.000Z",
      deliveryId: `del-${prefix}-${String(index)}`,
    };
    expectedOutcome = "grant";
  } else if (mod === 2) {
    payload = {
      payloadVersion: 1,
      eventKind: "goods-receipt",
      sourceDocumentId: `purchase-${prefix}-${String(index)}`,
      sourceLineId: "l1",
      partyId: "supplier-1",
      sellableId: "prod-1",
      quantity: "1",
      warrantyPolicy: completePolicySnapshot({
        policyId: "bench-pol-received",
        tracking: "quantity",
        direction: "received",
        startsOn: "delivery",
      }),
      occurredAt: "2026-04-10T09:00:00.000Z",
      receiptId: `gr-${prefix}-${String(index)}`,
    };
    expectedOutcome = "grant";
  } else {
    payload = {
      payloadVersion: 1,
      eventKind: "customer-return",
      sourceDocumentId: `sale-return-${prefix}-${String(index)}`,
      sourceLineId: "l1",
      partyId: "party-1",
      sellableId: "prod-1",
      quantity: "1",
      warrantyPolicy: completePolicySnapshot({
        policyId: "bench-pol-return",
        tracking: "quantity",
        direction: "issued",
        startsOn: "delivery",
      }),
      occurredAt: null,
      returnId: `ret-${prefix}-${String(index)}`,
    };
    expectedOutcome = "no-grant";
  }

  const factId = payload.deliveryId ?? payload.receiptId ?? payload.returnId;
  const envelope = {
    companyId,
    producer: "billing",
    messageId: `warranty-bench:${prefix}:${String(index)}`,
    topic: "billing.warranty-grant-requested",
    aggregateId: factId,
    idempotencyKey: `warranty:${payload.eventKind}:${factId}:l1`,
    payloadVersion: 1,
    payload,
    receivedAt: "2026-06-15T11:00:00.000Z",
  };
  const conflictPayload = structuredClone(payload);
  conflictPayload.sourceLineId = `l1-conflict-${String(index)}`;
  const conflictEnvelope = { ...structuredClone(envelope), payload: conflictPayload };
  return { index, envelope, conflictEnvelope, expectedOutcome };
}

export function verifySameConsumeResult(first, replay, label) {
  if (first.outcome !== replay.outcome) {
    throw new Error(`${label}: replay outcome ${replay.outcome} != ${first.outcome}`);
  }
  if (first.outcome === "grant") {
    if (replay.grantId !== first.grantId || replay.factId !== first.factId) {
      throw new Error(`${label}: replay grant/fact differs from original`);
    }
  } else if (replay.factId !== first.factId) {
    throw new Error(`${label}: replay return fact differs from original`);
  }
}
