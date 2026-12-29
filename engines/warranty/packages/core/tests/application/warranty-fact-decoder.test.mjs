import test from "node:test";
import assert from "node:assert/strict";
import {
  BILLING_WARRANTY_EVENT_KINDS,
  BILLING_WARRANTY_GRANT_REQUESTED_TOPIC,
  BILLING_WARRANTY_PAYLOAD_VERSION,
  ApplicationError,
  WarrantyIntegrationError,
  decodeBillingWarrantyGrantRequested,
} from "../../dist/internal.js";
import {
  customerReturnEnvelope,
  goodsReceiptEnvelope,
  quantityDeliveryEnvelope,
  serviceDeliveryEnvelope,
  supplierReturnEnvelope,
  unitDeliveryEnvelope,
} from "../support/billing-warranty-fixtures.mjs";

function assertIntegrationError(error, name, classification) {
  assert.ok(error instanceof WarrantyIntegrationError);
  assert.ok(error instanceof ApplicationError);
  assert.equal(error.name, name);
  assert.equal(error.classification, classification);
  return true;
}

test("decoder v1: accepts real billing fixtures for quantity, unit, receipts and returns", () => {
  assert.equal(BILLING_WARRANTY_GRANT_REQUESTED_TOPIC, "billing.warranty-grant-requested");
  assert.equal(BILLING_WARRANTY_PAYLOAD_VERSION, 1);
  assert.deepEqual(BILLING_WARRANTY_EVENT_KINDS, [
    "product-delivery",
    "service-delivery",
    "goods-receipt",
    "customer-return",
    "supplier-return",
  ]);

  const quantity = decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope());
  assert.equal(quantity.topic, "billing.warranty-grant-requested");
  assert.equal(quantity.producer, "billing");
  assert.equal(quantity.eventKind, "product-delivery");
  assert.equal(quantity.factKey, "deliveryId");
  assert.equal(quantity.factId, "del-1");
  assert.equal(quantity.sourceDocumentId, "sale-qty");
  assert.equal(quantity.sourceLineId, "l1");
  assert.equal(quantity.partyId, "party-1");
  assert.equal(quantity.sellableId, "prod-1");
  assert.equal(quantity.quantity, "1");
  assert.deepEqual(quantity.unitIds, []);
  assert.equal(quantity.tracking, "quantity");
  assert.equal(quantity.policyId, "pol-qty");
  assert.equal(quantity.policyVersion, 1);
  assert.equal(quantity.occurredAt, "2026-04-01T10:00:00.000Z");
  assert.equal(quantity.receivedAt, "2026-04-01T10:05:00.000Z");
  assert.match(quantity.payloadFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(Object.isFrozen(quantity), true);
  assert.equal(Object.isFrozen(quantity.warrantyPolicy), true);
  assert.equal(Object.isFrozen(quantity.unitIds), true);

  const unit = decodeBillingWarrantyGrantRequested(unitDeliveryEnvelope());
  assert.equal(unit.tracking, "unit");
  assert.deepEqual(unit.unitIds, ["u1"]);
  assert.equal(unit.quantity, "1");
  assert.equal(unit.factId, "del-u1");

  const service = decodeBillingWarrantyGrantRequested(serviceDeliveryEnvelope());
  assert.equal(service.eventKind, "service-delivery");
  assert.equal(service.factKey, "deliveryId");
  assert.equal(service.sellableId, "svc-1");

  const receipt = decodeBillingWarrantyGrantRequested(goodsReceiptEnvelope());
  assert.equal(receipt.eventKind, "goods-receipt");
  assert.equal(receipt.factKey, "receiptId");
  assert.equal(receipt.factId, "gr-1");
  assert.equal(receipt.policyVersion, 1);

  const customerReturn = decodeBillingWarrantyGrantRequested(customerReturnEnvelope());
  assert.equal(customerReturn.eventKind, "customer-return");
  assert.equal(customerReturn.factKey, "returnId");
  assert.equal(customerReturn.factId, "ret-c1");
  assert.equal(customerReturn.occurredAt, null);

  const supplierReturn = decodeBillingWarrantyGrantRequested(supplierReturnEnvelope());
  assert.equal(supplierReturn.eventKind, "supplier-return");
  assert.equal(supplierReturn.factKey, "returnId");
  assert.equal(supplierReturn.factId, "ret-s1");
  assert.deepEqual(supplierReturn.unitIds, ["pu1"]);

  const nullable = decodeBillingWarrantyGrantRequested(
    quantityDeliveryEnvelope(
      {
        sourceDocumentId: null,
        sourceLineId: null,
        partyId: null,
        sellableId: null,
        occurredAt: null,
      },
      { receivedAt: "2026-04-01T10:06:00.000Z" },
    ),
  );
  assert.equal(nullable.sourceDocumentId, null);
  assert.equal(nullable.sourceLineId, null);
  assert.equal(nullable.partyId, null);
  assert.equal(nullable.sellableId, null);
  assert.equal(nullable.occurredAt, null);
  assert.match(nullable.payloadFingerprint, /^[0-9a-f]{64}$/);
  // El fingerprint es del payload semantico: receivedAt no lo altera.
  const samePayloadLater = decodeBillingWarrantyGrantRequested(
    quantityDeliveryEnvelope({}, { receivedAt: "2026-04-02T00:00:00.000Z" }),
  );
  assert.equal(samePayloadLater.payloadFingerprint, quantity.payloadFingerprint);
});

test("decoder v1: rejects unknown topic, version, kind and malformed envelopes permanently", () => {
  assert.throws(
    () =>
      decodeBillingWarrantyGrantRequested(
        quantityDeliveryEnvelope({}, { topic: "billing.other-topic" }),
      ),
    (error) => assertIntegrationError(error, "UnsupportedWarrantyTopicError", "permanent"),
  );
  assert.throws(
    () => decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope({}, { payloadVersion: 2 })),
    (error) => assertIntegrationError(error, "UnsupportedWarrantyPayloadVersionError", "permanent"),
  );
  assert.throws(
    () =>
      decodeBillingWarrantyGrantRequested({
        ...quantityDeliveryEnvelope(),
        payload: { ...quantityDeliveryEnvelope().payload, payloadVersion: 3 },
      }),
    (error) => assertIntegrationError(error, "UnsupportedWarrantyPayloadVersionError", "permanent"),
  );
  assert.throws(
    () =>
      decodeBillingWarrantyGrantRequested(
        quantityDeliveryEnvelope({ eventKind: "warranty-claim" }),
      ),
    (error) => assertIntegrationError(error, "UnsupportedWarrantyEventKindError", "permanent"),
  );
  assert.throws(
    () => decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope({}, { messageId: " " })),
    (error) => assertIntegrationError(error, "InvalidWarrantyEnvelopeError", "permanent"),
  );
  assert.throws(
    () => decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope({}, { producer: "" })),
    (error) => assertIntegrationError(error, "InvalidWarrantyEnvelopeError", "permanent"),
  );
  assert.throws(
    () => decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope({}, { receivedAt: "bad" })),
    (error) => assertIntegrationError(error, "InvalidWarrantyEnvelopeError", "permanent"),
  );
  assert.throws(
    () => decodeBillingWarrantyGrantRequested(null),
    (error) => assertIntegrationError(error, "InvalidWarrantyEnvelopeError", "permanent"),
  );
});

test("decoder v1: rejects malformed fact payloads and invalid unit or policy shapes permanently", () => {
  const invalidPayload = (payloadOverrides, envelopeOverrides = {}) =>
    assert.throws(
      () =>
        decodeBillingWarrantyGrantRequested(
          quantityDeliveryEnvelope(payloadOverrides, envelopeOverrides),
        ),
      (error) => assertIntegrationError(error, "InvalidWarrantyFactError", "permanent"),
    );

  invalidPayload({ deliveryId: " " });
  invalidPayload({ deliveryId: undefined });
  invalidPayload({ quantity: "0" });
  invalidPayload({ quantity: "not-a-decimal" });
  invalidPayload({ quantity: 2 });
  invalidPayload({ occurredAt: "2026-04-01" });
  invalidPayload({ sourceDocumentId: 7 });
  invalidPayload({ partyId: " " });
  invalidPayload({ sellableId: 7 });
  invalidPayload({ warrantyPolicy: null });
  invalidPayload({ warrantyPolicy: { tracking: "serial" } });
  invalidPayload({ warrantyPolicy: { policyId: " ", tracking: "quantity" } });
  invalidPayload({ warrantyPolicy: { policyId: "pol", policyVersion: 0, tracking: "quantity" } });

  // unitIds solo se aceptan como mensaje de una unidad con tracking unit y cantidad 1.
  invalidPayload({ unitIds: ["u1"] });
  invalidPayload({
    eventKind: "product-delivery",
    unitIds: [],
    warrantyPolicy: {
      policyId: "pol-unit",
      tracking: "unit",
      schemaVersion: 1,
    },
  });
  invalidPayload({
    eventKind: "product-delivery",
    unitIds: ["u1", "u2"],
    quantity: "1",
    warrantyPolicy: { policyId: "pol-unit", tracking: "unit" },
  });
  invalidPayload({
    eventKind: "product-delivery",
    unitIds: ["u1"],
    quantity: "2",
    warrantyPolicy: { policyId: "pol-unit", tracking: "unit" },
  });
  invalidPayload({
    eventKind: "product-delivery",
    unitIds: ["u1", "u1"],
    quantity: "2",
    warrantyPolicy: { policyId: "pol-unit", tracking: "unit" },
  });
  invalidPayload({
    eventKind: "goods-receipt",
    deliveryId: undefined,
    receiptId: "",
  });
});
