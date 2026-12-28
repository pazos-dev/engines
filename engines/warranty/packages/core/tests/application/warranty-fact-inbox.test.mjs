import test from "node:test";
import assert from "node:assert/strict";
import {
  CompanyScope,
  GrantCommands,
  GrantQueries,
  IdempotencyError,
  InMemoryWarrantyPolicyStore,
  PolicyCommands,
  WarrantyFactCommands,
  WarrantyIntegrationError,
  decodeBillingWarrantyGrantRequested,
} from "../../dist/internal.js";
import {
  customerReturnEnvelope,
  goodsReceiptEnvelope,
  policyReference,
  quantityDeliveryEnvelope,
  quantityDeliveryPayload,
  serviceDeliveryEnvelope,
  supplierReturnEnvelope,
  unitDeliveryEnvelope,
  warrantyEnvelope,
} from "../support/billing-warranty-fixtures.mjs";

function createIds(prefix = "id") {
  let next = 0;
  return {
    newId() {
      next += 1;
      return `${prefix}-${next}`;
    },
  };
}

function fixedClock(iso = "2026-04-01T10:10:00.000Z") {
  const instant = new Date(iso);
  return { now: () => new Date(instant.getTime()) };
}

function setup(prefix = "id") {
  const scope = new CompanyScope("company-a", "scope-actor");
  const store = new InMemoryWarrantyPolicyStore(scope);
  const commands = new WarrantyFactCommands(store, {
    idGenerator: createIds(prefix),
    clock: fixedClock(),
  });
  const policyCommands = new PolicyCommands(store, {
    idGenerator: createIds(`${prefix}-policy`),
  });
  const grantCommands = new GrantCommands(store, {
    idGenerator: createIds(`${prefix}-grant`),
    clock: fixedClock(),
  });
  const grantQueries = new GrantQueries(store);
  return { scope, store, commands, policyCommands, grantCommands, grantQueries };
}

function assertPending(error, name) {
  assert.ok(error instanceof WarrantyIntegrationError);
  assert.equal(error.name, name);
  assert.equal(error.classification, "pending");
  return true;
}

function assertConflict(error) {
  assert.ok(error instanceof IdempotencyError);
  assert.equal(error.code, "IDEMPOTENCY_KEY_CONFLICT");
  assert.equal(error.name, "IdempotencyKeyConflictError");
  return true;
}

test("inbox: quantity and unit delivery facts create issued grants with date and source identity", async () => {
  const ctx = setup();
  const quantity = await ctx.commands.consumeBillingFact(quantityDeliveryEnvelope());
  assert.equal(quantity.outcome, "grant");
  assert.equal(quantity.eventKind, "product-delivery");
  assert.equal(quantity.factId, "del-1");
  assert.equal(quantity.direction, "issued");
  assert.equal(quantity.subject.kind, "quantity");
  assert.equal(quantity.subject.sellableId, "prod-1");
  assert.equal(quantity.subject.quantity, "1");
  assert.equal(quantity.occurredAt, "2026-04-01T10:00:00.000Z");

  const grant = await ctx.grantQueries.getGrant(quantity.grantId);
  const registeredEvents = ctx.store.outbox
    .listMessages()
    .filter((message) => message.topic === "warranty.grant-registered");
  assert.equal(registeredEvents.length, 1);
  assert.equal(registeredEvents[0].id, `grant-registered:${quantity.grantId}`);
  assert.equal(registeredEvents[0].payload.payloadVersion, 1);
  assert.equal(grant.origin, "billing");
  assert.equal(grant.direction, "issued");
  assert.equal(grant.startsOn, "delivery");
  assert.equal(grant.startsAt, "2026-04-01T10:00:00.000Z");
  assert.equal(grant.endsAt, "2027-04-01T10:00:00.000Z");
  assert.equal(grant.recordedAt, "2026-04-01T10:10:00.000Z");
  assert.deepEqual(grant.sourceFact, {
    producer: "billing",
    factKind: "product-delivery",
    factId: "del-1",
    sourceDocumentId: "sale-qty",
    sourceLineId: "l1",
  });
  assert.equal(grant.snapshot.policyId, "pol-qty");
  assert.equal(grant.snapshot.policyVersion, 1);
  assert.equal(grant.snapshot.tracking, "quantity");
  assert.equal("companyId" in grant, false);
  assert.equal(
    (
      await ctx.grantQueries.getCoverage({
        grantId: grant.id,
        at: "2026-06-01T00:00:00.000Z",
      })
    ).status,
    "active",
  );

  const unit = await ctx.commands.consumeBillingFact(unitDeliveryEnvelope());
  assert.equal(unit.outcome, "grant");
  assert.equal(unit.subject.kind, "unit");
  assert.equal(unit.subject.unitId, "u1");
  assert.equal(unit.subject.quantity, "1");
  const unitGrant = await ctx.grantQueries.getGrant(unit.grantId);
  assert.equal(unitGrant.snapshot.tracking, "unit");
  assert.equal(unitGrant.sourceFact.unitId, "u1");
  assert.equal(unitGrant.sourceFact.factId, "del-u1");
  assert.equal((await ctx.grantQueries.listGrants()).length, 2);
});

test("inbox: service delivery and goods receipt map direction, counterparty and snapshot", async () => {
  const ctx = setup();
  const service = await ctx.commands.consumeBillingFact(serviceDeliveryEnvelope());
  assert.equal(service.outcome, "grant");
  assert.equal(service.eventKind, "service-delivery");
  assert.equal(service.direction, "issued");
  const serviceGrant = await ctx.grantQueries.getGrant(service.grantId);
  assert.equal(serviceGrant.subject.kind, "quantity");
  assert.equal(serviceGrant.subject.quantity, "2");
  assert.equal(serviceGrant.counterpartyId, "party-1");
  assert.equal(serviceGrant.snapshot.policyId, "pol-svc");
  assert.equal(serviceGrant.endsAt, "2026-11-02T12:00:00.000Z");

  const receipt = await ctx.commands.consumeBillingFact(goodsReceiptEnvelope());
  assert.equal(receipt.outcome, "grant");
  assert.equal(receipt.eventKind, "goods-receipt");
  assert.equal(receipt.direction, "received");
  const receiptGrant = await ctx.grantQueries.getGrant(receipt.grantId);
  assert.equal(receiptGrant.direction, "received");
  assert.equal(receiptGrant.counterpartyId, "supplier-1");
  assert.equal(receiptGrant.sourceFact.factKind, "goods-receipt");
  assert.equal(receiptGrant.sourceFact.factId, "gr-1");
  assert.equal(receiptGrant.startsAt, "2026-04-10T09:00:00.000Z");
  assert.equal(receiptGrant.snapshot.direction, "received");
});

test("inbox: null occurredAt keeps the grant pending without inventing a date", async () => {
  const ctx = setup();
  const result = await ctx.commands.consumeBillingFact(
    quantityDeliveryEnvelope({ occurredAt: null }, { messageId: "warranty:null-date" }),
  );
  assert.equal(result.outcome, "grant");
  const grant = await ctx.grantQueries.getGrant(result.grantId);
  assert.equal(grant.occurredAt, undefined);
  assert.equal(grant.startsAt, undefined);
  assert.equal(grant.endsAt, undefined);
  const coverage = await ctx.grantQueries.getCoverage({
    grantId: grant.id,
    at: "2026-06-01T00:00:00.000Z",
  });
  assert.equal(coverage.status, "pending");
  assert.equal(typeof coverage.pendingReason, "string");
});

test("inbox: returns never create grants and record a replay-safe no-grant outcome", async () => {
  const ctx = setup();
  const envelope = customerReturnEnvelope();
  const first = await ctx.commands.consumeBillingFact(envelope);
  assert.deepEqual(first, {
    outcome: "no-grant",
    reason: "return-fact",
    eventKind: "customer-return",
    factId: "ret-c1",
    sourceDocumentId: "sale-ret-qty",
    sourceLineId: "l1",
    partyId: "party-1",
    sellableId: "prod-1",
    quantity: "1",
    unitIds: [],
    occurredAt: null,
    tracking: "quantity",
    policyId: "pol-qty",
  });
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);
  const replay = await ctx.commands.consumeBillingFact(envelope);
  assert.deepEqual(replay, first);

  const stored = await ctx.store.inbox.find({
    producer: envelope.producer,
    consumer: "warranty",
    messageId: envelope.messageId,
  });
  assert.equal(stored.status, "ignored");
  assert.equal(stored.payloadVersion, 1);
  assert.deepEqual(stored.result, first);
  assert.equal(stored.receivedAt.toISOString(), envelope.receivedAt);
  assert.equal(stored.processedAt.toISOString(), "2026-04-01T10:10:00.000Z");

  const supplier = await ctx.commands.consumeBillingFact(supplierReturnEnvelope());
  assert.equal(supplier.outcome, "no-grant");
  assert.equal(supplier.eventKind, "supplier-return");
  assert.equal(supplier.factId, "ret-s1");
  assert.deepEqual(supplier.unitIds, ["pu1"]);
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);
});

test("inbox: pending sellable or snapshot outcomes roll back and retry after the host resolves them", async () => {
  const ctx = setup();

  const missingSellable = serviceDeliveryEnvelope(
    {
      sellableId: null,
      sourceLineId: "s2",
      deliveryId: "del-manual",
    },
    { messageId: "warranty:manual-service" },
  );
  await assert.rejects(
    () => ctx.commands.consumeBillingFact(missingSellable),
    (error) => assertPending(error, "WarrantyFactSellablePendingError"),
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);
  assert.equal(
    await ctx.store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "warranty:manual-service",
    }),
    null,
  );

  const policyRef = quantityDeliveryEnvelope(
    {
      sourceLineId: "l-ref",
      deliveryId: "del-ref",
      warrantyPolicy: policyReference("quantity"),
    },
    { messageId: "warranty:policy-ref" },
  );
  await assert.rejects(
    () => ctx.commands.consumeBillingFact(policyRef),
    (error) => assertPending(error, "WarrantyFactSnapshotPendingError"),
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);
  assert.equal(
    await ctx.store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "warranty:policy-ref",
    }),
    null,
  );

  const incomplete = quantityDeliveryEnvelope(
    {
      sourceLineId: "l-incomplete",
      deliveryId: "del-incomplete",
      warrantyPolicy: { policyId: "pol-incomplete", tracking: "quantity" },
    },
    { messageId: "warranty:incomplete-snapshot" },
  );
  await assert.rejects(
    () => ctx.commands.consumeBillingFact(incomplete),
    (error) => assertPending(error, "WarrantyFactSnapshotPendingError"),
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);

  // El host crea la politica y congela su snapshot; el mensaje pendiente se reintenta igual.
  await ctx.policyCommands.createPolicy({
    id: "pol-ref",
    name: "Referenced policy",
    description: "Cobertura de referencia",
    direction: "issued",
    startsOn: "delivery",
    term: { length: 12, unit: "month" },
    coverage: {
      description: "Falla mecanica cubierta",
      inclusions: ["Repuesto"],
      exclusions: ["Golpe"],
    },
    replacementPolicy: "remaining",
  });
  await ctx.policyCommands.createPolicySnapshot({
    policyId: "pol-ref",
    tracking: "quantity",
  });

  const resolved = await ctx.commands.consumeBillingFact(policyRef);
  assert.equal(resolved.outcome, "grant");
  const grant = await ctx.grantQueries.getGrant(resolved.grantId);
  assert.equal(grant.snapshot.policyId, "pol-ref");
  assert.equal(grant.snapshot.policyVersion, 1);
  assert.equal(grant.snapshot.tracking, "quantity");
  assert.equal(grant.startsAt, "2026-04-01T10:00:00.000Z");
  const stored = await ctx.store.inbox.find({
    producer: "billing",
    consumer: "warranty",
    messageId: "warranty:policy-ref",
  });
  assert.equal(stored.status, "processed");
  assert.deepEqual(stored.result, resolved);
});

test("inbox: replays stored results, rejects message conflicts and dedupes source facts", async () => {
  const ctx = setup();
  const envelope = quantityDeliveryEnvelope();
  const first = await ctx.commands.consumeBillingFact(envelope);
  const replay = await ctx.commands.consumeBillingFact(envelope);
  assert.deepEqual(replay, first);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);
  assert.equal(
    ctx.store.outbox
      .listMessages()
      .filter((message) => message.id === `grant-registered:${first.grantId}`).length,
    1,
  );

  // Otro mensaje con el mismo hecho semantico no duplica la garantia.
  const duplicateFact = quantityDeliveryEnvelope(
    {},
    {
      messageId: "warranty:same-fact-other-message",
      receivedAt: "2026-04-01T10:20:00.000Z",
    },
  );
  const duplicateResult = await ctx.commands.consumeBillingFact(duplicateFact);
  assert.deepEqual(duplicateResult, first);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);

  // Mismo messageId con payload distinto: conflicto tipado, sin efecto nuevo.
  const conflictingPayload = quantityDeliveryEnvelope(
    { quantity: "2" },
    { messageId: envelope.messageId },
  );
  await assert.rejects(() => ctx.commands.consumeBillingFact(conflictingPayload), assertConflict);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);
  const storedAfterConflict = await ctx.store.inbox.find({
    producer: "billing",
    consumer: "warranty",
    messageId: envelope.messageId,
  });
  assert.deepEqual(storedAfterConflict.result, first);

  // Mismo hecho de origen con payload semantico distinto y otro mensaje: conflicto durable.
  const conflictingFact = quantityDeliveryEnvelope(
    { quantity: "3" },
    { messageId: "warranty:conflicting-fact" },
  );
  await assert.rejects(() => ctx.commands.consumeBillingFact(conflictingFact), assertConflict);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);
  assert.equal(
    await ctx.store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "warranty:conflicting-fact",
    }),
    null,
  );
});

test("inbox: two producers with the same messageId do not collide", async () => {
  const ctx = setup();
  const first = await ctx.commands.consumeBillingFact(
    warrantyEnvelope(quantityDeliveryPayload(), {
      producer: "billing",
      messageId: "shared-message-id",
    }),
  );
  const second = await ctx.commands.consumeBillingFact(
    warrantyEnvelope(
      quantityDeliveryPayload({
        deliveryId: "del-other-producer",
        sourceLineId: "l2",
        warrantyPolicy: {
          ...quantityDeliveryPayload().warrantyPolicy,
          policyId: "pol-other",
        },
      }),
      {
        producer: "other-producer",
        messageId: "shared-message-id",
        receivedAt: "2026-04-01T10:30:00.000Z",
      },
    ),
  );
  assert.equal(first.outcome, "grant");
  assert.equal(second.outcome, "grant");
  assert.notEqual(second.grantId, first.grantId);
  assert.equal((await ctx.grantQueries.listGrants()).length, 2);
  const storedFirst = await ctx.store.inbox.find({
    producer: "billing",
    consumer: "warranty",
    messageId: "shared-message-id",
  });
  const storedSecond = await ctx.store.inbox.find({
    producer: "other-producer",
    consumer: "warranty",
    messageId: "shared-message-id",
  });
  assert.deepEqual(storedFirst.result, first);
  assert.deepEqual(storedSecond.result, second);
});

test("decoder exposes the payload fingerprint used by the inbox conflict check", () => {
  const envelope = quantityDeliveryEnvelope();
  const decoded = decodeBillingWarrantyGrantRequested(envelope);
  const same = decodeBillingWarrantyGrantRequested({
    ...envelope,
    receivedAt: "2026-04-02T00:00:00.000Z",
  });
  const changed = decodeBillingWarrantyGrantRequested(quantityDeliveryEnvelope({ quantity: "2" }));
  assert.equal(decoded.payloadFingerprint, same.payloadFingerprint);
  assert.notEqual(decoded.payloadFingerprint, changed.payloadFingerprint);
});

test("inbox rejects a fact whose companyId does not match the authorized scope", async () => {
  const ctx = setup();
  await assert.rejects(
    () => ctx.commands.consumeBillingFact(quantityDeliveryEnvelope({}, { companyId: "company-b" })),
    (error) =>
      error instanceof WarrantyIntegrationError &&
      error.name === "WarrantyFactCompanyMismatchError" &&
      error.classification === "permanent",
  );
  assert.equal((await ctx.grantQueries.listGrants()).length, 0);
  assert.equal(
    await ctx.store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "warranty-grant-requested:product-delivery:del-1:l1",
    }),
    null,
  );
});

test("inbox rejects a conflicting complete snapshot for the same source fact", async () => {
  const ctx = setup();
  const first = await ctx.commands.consumeBillingFact(quantityDeliveryEnvelope());
  assert.equal(first.outcome, "grant");
  const basePolicy = quantityDeliveryPayload().warrantyPolicy;
  const conflicting = quantityDeliveryEnvelope(
    {
      warrantyPolicy: {
        ...basePolicy,
        coverage: {
          description: "Cobertura ampliada",
          inclusions: ["Repuesto", "Mano de obra"],
          exclusions: [],
        },
      },
    },
    { messageId: "warranty-grant-requested:product-delivery:del-1:l1:conflict" },
  );
  await assert.rejects(() => ctx.commands.consumeBillingFact(conflicting), assertConflict);
  assert.equal((await ctx.grantQueries.listGrants()).length, 1);
});
