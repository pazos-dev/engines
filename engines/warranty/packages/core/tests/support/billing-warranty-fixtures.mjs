// Fixtures con la forma real del payload v1 de Billing (`billing.warranty-grant-requested`).
// El snapshot completo viaja dentro de `warrantyPolicy` (Billing conserva extras opacos); los
// fixtures de referencia usan solo policyId/policyVersion/tracking para resolver el snapshot
// congelado almacenado en Warranty.

export const TOPIC = "billing.warranty-grant-requested";

export function completePolicySnapshot(overrides = {}) {
  return {
    policyId: "pol-qty",
    policyVersion: 1,
    schemaVersion: 1,
    name: "Standard 12 months",
    description: "Cobertura base",
    direction: "issued",
    startsOn: "delivery",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
    tracking: "quantity",
    ...overrides,
  };
}

export function policyReference(tracking = "quantity", overrides = {}) {
  return {
    policyId: "pol-ref",
    policyVersion: 1,
    tracking,
    term: { days: 30 },
    ...overrides,
  };
}

export function quantityDeliveryPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "product-delivery",
    sourceDocumentId: "sale-qty",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: completePolicySnapshot(),
    occurredAt: "2026-04-01T10:00:00.000Z",
    deliveryId: "del-1",
    ...overrides,
  };
}

export function unitDeliveryPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "product-delivery",
    sourceDocumentId: "sale-unit",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    unitIds: ["u1"],
    warrantyPolicy: completePolicySnapshot({
      policyId: "pol-unit",
      tracking: "unit",
    }),
    occurredAt: "2026-04-02T10:00:00.000Z",
    deliveryId: "del-u1",
    ...overrides,
  };
}

export function serviceDeliveryPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "service-delivery",
    sourceDocumentId: "sale-svc",
    sourceLineId: "s1",
    partyId: "party-1",
    sellableId: "svc-1",
    quantity: "2",
    warrantyPolicy: completePolicySnapshot({
      policyId: "pol-svc",
      startsOn: "delivery",
      term: { length: 6, unit: "month" },
    }),
    occurredAt: "2026-05-02T12:00:00.000Z",
    deliveryId: "del-svc",
    ...overrides,
  };
}

export function goodsReceiptPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "goods-receipt",
    sourceDocumentId: "purchase-1",
    sourceLineId: "l1",
    partyId: "supplier-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: completePolicySnapshot({
      policyId: "pol-received",
      direction: "received",
      startsOn: "delivery",
    }),
    occurredAt: "2026-04-10T09:00:00.000Z",
    receiptId: "gr-1",
    ...overrides,
  };
}

export function customerReturnPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "customer-return",
    sourceDocumentId: "sale-ret-qty",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    warrantyPolicy: completePolicySnapshot({
      policyId: "pol-qty",
      term: { days: 30 },
    }),
    occurredAt: null,
    returnId: "ret-c1",
    ...overrides,
  };
}

export function supplierReturnPayload(overrides = {}) {
  return {
    payloadVersion: 1,
    eventKind: "supplier-return",
    sourceDocumentId: "purchase-ret",
    sourceLineId: "l1",
    partyId: "supplier-1",
    sellableId: "prod-1",
    quantity: "1",
    unitIds: ["pu1"],
    warrantyPolicy: completePolicySnapshot({
      policyId: "pol-received",
      direction: "received",
      tracking: "unit",
    }),
    occurredAt: "2026-04-20T15:00:00.000Z",
    returnId: "ret-s1",
    ...overrides,
  };
}

export function warrantyEnvelope(payload, envelopeOverrides = {}) {
  const rawFactId = payload.deliveryId ?? payload.receiptId ?? payload.returnId;
  const factId =
    typeof rawFactId === "string" && rawFactId.trim().length > 0 ? rawFactId : "fact-missing";
  const unitSuffix =
    Array.isArray(payload.unitIds) && payload.unitIds.length > 0 ? `:${payload.unitIds[0]}` : "";
  const suffix = `${factId}:${payload.sourceLineId ?? ""}${unitSuffix}`;
  const base = {
    companyId: "company-a",
    producer: "billing",
    messageId: `warranty-grant-requested:${payload.eventKind}:${suffix}`,
    topic: TOPIC,
    aggregateId: factId,
    idempotencyKey: `warranty:${payload.eventKind}:${suffix}`,
    payloadVersion: 1,
    payload: { payloadVersion: 1, ...payload },
    receivedAt: "2026-04-01T10:05:00.000Z",
  };
  return { ...base, ...envelopeOverrides };
}

export function quantityDeliveryEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(quantityDeliveryPayload(payloadOverrides), envelopeOverrides);
}

export function unitDeliveryEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(unitDeliveryPayload(payloadOverrides), envelopeOverrides);
}

export function serviceDeliveryEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(serviceDeliveryPayload(payloadOverrides), envelopeOverrides);
}

export function goodsReceiptEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(goodsReceiptPayload(payloadOverrides), envelopeOverrides);
}

export function customerReturnEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(customerReturnPayload(payloadOverrides), envelopeOverrides);
}

export function supplierReturnEnvelope(payloadOverrides = {}, envelopeOverrides = {}) {
  return warrantyEnvelope(supplierReturnPayload(payloadOverrides), envelopeOverrides);
}
