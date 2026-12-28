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
} from "../../core/dist/internal.js";
import { PostgresWarrantyPolicyStore } from "../dist/index.js";
import {
  customerReturnEnvelope,
  goodsReceiptEnvelope,
  policyReference,
  quantityDeliveryEnvelope,
  quantityDeliveryPayload,
  unitDeliveryEnvelope,
  warrantyEnvelope,
} from "../../core/tests/support/billing-warranty-fixtures.mjs";
import { withDatabase } from "./support/database.mjs";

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

function policyInput(overrides = {}) {
  return {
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
    ...overrides,
  };
}

async function withCompany(app, companyId, work) {
  const client = await app.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.company_id', $1, true)", [companyId]);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function expectSqlError(client, sql, values, check) {
  await client.query("savepoint expected_error");
  try {
    await assert.rejects(client.query(sql, values), check);
  } finally {
    await client.query("rollback to savepoint expected_error");
  }
}

test("warranty postgres inbox: atomic effects, stored replay, conflict and pending rollback", async () => {
  await withDatabase(async (_admin, app) => {
    const store = new PostgresWarrantyPolicyStore(app, {
      companyId: "company-a",
      actorId: "scope-actor",
    });
    const commands = new WarrantyFactCommands(store, {
      idGenerator: createIds("fact"),
      clock: fixedClock(),
    });
    const policyCommands = new PolicyCommands(store, { idGenerator: createIds("policy") });
    const grantQueries = new GrantQueries(store);

    const envelope = quantityDeliveryEnvelope({}, { messageId: "warranty:pg-quantity" });
    const result = await commands.consumeBillingFact(envelope);
    assert.equal(result.outcome, "grant");
    const grant = await grantQueries.getGrant(result.grantId);
    assert.equal(grant.origin, "billing");
    assert.equal(grant.direction, "issued");
    assert.equal(grant.startsAt, "2026-04-01T10:00:00.000Z");
    assert.equal(grant.endsAt, "2027-04-01T10:00:00.000Z");
    assert.deepEqual(grant.sourceFact, {
      producer: "billing",
      factKind: "product-delivery",
      factId: "del-1",
      sourceDocumentId: "sale-qty",
      sourceLineId: "l1",
    });

    const registered = await withCompany(app, "company-a", async (client) => {
      const { rows } = await client.query(
        `select id, producer, topic, payload, status from warranty.outbox_message
          where company_id = 'company-a' and aggregate_id = $1`,
        [result.grantId],
      );
      return rows;
    });
    assert.equal(registered.length, 1);
    assert.equal(registered[0].id, `grant-registered:${result.grantId}`);
    assert.equal(registered[0].producer, "warranty");
    assert.equal(registered[0].topic, "warranty.grant-registered");
    assert.equal(registered[0].payload.payloadVersion, 1);
    assert.equal(registered[0].payload.origin, "billing");
    assert.equal(registered[0].status, "pending");

    const storedRow = await withCompany(app, "company-a", async (client) => {
      const { rows } = await client.query(
        `select producer, consumer, topic, payload_version, payload_fingerprint, status, result,
                received_at, processed_at
           from warranty.inbox_message
          where message_id = $1`,
        [envelope.messageId],
      );
      return rows[0];
    });
    assert.equal(storedRow.producer, "billing");
    assert.equal(storedRow.consumer, "warranty");
    assert.equal(storedRow.topic, "billing.warranty-grant-requested");
    assert.equal(storedRow.payload_version, 1);
    assert.match(storedRow.payload_fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(storedRow.status, "processed");
    assert.deepEqual(storedRow.result, result);
    assert.equal(new Date(storedRow.received_at).toISOString(), envelope.receivedAt);
    assert.equal(new Date(storedRow.processed_at).toISOString(), "2026-04-01T10:10:00.000Z");

    const replay = await commands.consumeBillingFact(envelope);
    assert.deepEqual(replay, result);
    const counts = await withCompany(app, "company-a", async (client) => {
      const grants = await client.query("select count(*)::int as count from warranty.grants");
      const inbox = await client.query("select count(*)::int as count from warranty.inbox_message");
      const outbox = await client.query(
        "select count(*)::int as count from warranty.outbox_message",
      );
      return {
        grants: grants.rows[0].count,
        inbox: inbox.rows[0].count,
        outbox: outbox.rows[0].count,
      };
    });
    assert.deepEqual(counts, { grants: 1, inbox: 1, outbox: 1 });

    await assert.rejects(
      () =>
        commands.consumeBillingFact(
          quantityDeliveryEnvelope({ quantity: "2" }, { messageId: envelope.messageId }),
        ),
      (error) => error instanceof IdempotencyError && error.code === "IDEMPOTENCY_KEY_CONFLICT",
    );

    const returned = await commands.consumeBillingFact(
      customerReturnEnvelope({}, { messageId: "warranty:pg-return" }),
    );
    assert.equal(returned.outcome, "no-grant");
    assert.equal(returned.reason, "return-fact");
    const storedReturn = await store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: "warranty:pg-return",
    });
    assert.equal(storedReturn.status, "ignored");
    assert.deepEqual(storedReturn.result, returned);
    assert.equal((await grantQueries.listGrants()).length, 1);

    // Pending snapshot: rollback deja cero fila de inbox y cero grant; el reintento funciona.
    const policyRefEnvelope = quantityDeliveryEnvelope(
      {
        deliveryId: "del-ref",
        sourceLineId: "l-ref",
        warrantyPolicy: policyReference("quantity"),
      },
      { messageId: "warranty:pg-policy-ref" },
    );
    await assert.rejects(
      () => commands.consumeBillingFact(policyRefEnvelope),
      (error) =>
        error instanceof WarrantyIntegrationError &&
        error.name === "WarrantyFactSnapshotPendingError" &&
        error.classification === "pending",
    );
    assert.equal((await grantQueries.listGrants()).length, 1);
    assert.equal(
      await store.inbox.find({
        producer: "billing",
        consumer: "warranty",
        messageId: "warranty:pg-policy-ref",
      }),
      null,
    );
    const afterPendingOutbox = await withCompany(app, "company-a", async (client) => {
      const { rows } = await client.query(
        "select count(*)::int as count from warranty.outbox_message",
      );
      return rows[0].count;
    });
    assert.equal(afterPendingOutbox, 1);

    await policyCommands.createPolicy(policyInput({ id: "pol-ref", name: "Ref policy" }));
    await policyCommands.createPolicySnapshot({ policyId: "pol-ref", tracking: "quantity" });
    const resolved = await commands.consumeBillingFact(policyRefEnvelope);
    assert.equal(resolved.outcome, "grant");
    const refGrant = await grantQueries.getGrant(resolved.grantId);
    assert.equal(refGrant.snapshot.policyId, "pol-ref");
    assert.equal(refGrant.snapshot.policyVersion, 1);
    assert.equal(refGrant.startsAt, "2026-04-01T10:00:00.000Z");

    const nullDate = await commands.consumeBillingFact(
      quantityDeliveryEnvelope(
        { deliveryId: "del-null", sourceLineId: "l-null", occurredAt: null },
        { messageId: "warranty:pg-null-date" },
      ),
    );
    const pendingGrant = await grantQueries.getGrant(nullDate.grantId);
    assert.equal(pendingGrant.startsAt, undefined);
    assert.equal(pendingGrant.endsAt, undefined);
  });
});

test("warranty postgres inbox: isolates companies and producers on a reused pool connection", async () => {
  await withDatabase(
    async (_admin, app) => {
      const storeA = new PostgresWarrantyPolicyStore(app, {
        companyId: "company-a",
        actorId: "actor-a",
      });
      const storeB = new PostgresWarrantyPolicyStore(app, {
        companyId: "company-b",
        actorId: "actor-b",
      });
      const commandsA = new WarrantyFactCommands(storeA, {
        idGenerator: createIds("a"),
        clock: fixedClock(),
      });
      const commandsB = new WarrantyFactCommands(storeB, {
        idGenerator: createIds("b"),
        clock: fixedClock(),
      });
      const envelope = quantityDeliveryEnvelope({}, { messageId: "shared-message" });
      const envelopeB = quantityDeliveryEnvelope(
        {},
        { messageId: "shared-message", companyId: "company-b" },
      );

      const resultA = await commandsA.consumeBillingFact(envelope);
      const resultB = await commandsB.consumeBillingFact(envelopeB);
      assert.equal(resultA.outcome, "grant");
      assert.equal(resultB.outcome, "grant");
      assert.notEqual(resultA.grantId, resultB.grantId);

      // Alternancia sobre la misma unica conexion del pool.
      assert.deepEqual(await commandsA.consumeBillingFact(envelope), resultA);
      assert.deepEqual(await commandsB.consumeBillingFact(envelopeB), resultB);
      const grantsA = await new GrantQueries(storeA).listGrants();
      const grantsB = await new GrantQueries(storeB).listGrants();
      assert.deepEqual(
        grantsA.map((grant) => grant.id),
        [resultA.grantId],
      );
      assert.deepEqual(
        grantsB.map((grant) => grant.id),
        [resultB.grantId],
      );

      const inboxA = await storeA.inbox.find({
        producer: "billing",
        consumer: "warranty",
        messageId: "shared-message",
      });
      const inboxB = await storeB.inbox.find({
        producer: "billing",
        consumer: "warranty",
        messageId: "shared-message",
      });
      assert.deepEqual(inboxA.result, resultA);
      assert.deepEqual(inboxB.result, resultB);

      // Dos productores distintos con el mismo messageId no chocan en el inbox.
      const otherProducer = await commandsA.consumeBillingFact(
        warrantyEnvelope(
          quantityDeliveryPayload({
            deliveryId: "del-other-producer",
            sourceLineId: "l2",
            warrantyPolicy: {
              ...quantityDeliveryPayload().warrantyPolicy,
              policyId: "pol-other",
            },
          }),
          { producer: "other-producer", messageId: "shared-message" },
        ),
      );
      assert.equal(otherProducer.outcome, "grant");
      assert.notEqual(otherProducer.grantId, resultA.grantId);
      assert.equal((await new GrantQueries(storeA).listGrants()).length, 2);

      // Escritura con company_id ajeno rechazada por WITH CHECK.
      await assert.rejects(
        () =>
          withCompany(app, "company-a", (client) =>
            client.query(
              `insert into warranty.inbox_message
                 (company_id, producer, consumer, message_id, topic, payload_version,
                  payload_fingerprint, status, result, received_at, processed_at)
               values ('company-b', 'billing', 'warranty', 'forged', $1, 1, $2, 'processed',
                       '{}'::jsonb, now(), now())`,
              ["billing.warranty-grant-requested", "a".repeat(64)],
            ),
          ),
        (error) => error.code === "42501",
      );

      // Sin contexto de empresa no hay acceso (deny by default).
      const raw = await app.connect();
      try {
        const { rows } = await raw.query(
          "select count(*)::int as count from warranty.inbox_message",
        );
        assert.equal(rows[0].count, 0);
      } finally {
        raw.release();
      }
    },
    { max: 1 },
  );
});

test("warranty postgres inbox: enforces constraints and immutability of processed messages", async () => {
  await withDatabase(async (_admin, app) => {
    await withCompany(app, "company-a", async (client) => {
      const insert = `insert into warranty.inbox_message
        (company_id, producer, consumer, message_id, topic, payload_version, payload_fingerprint,
         status, result, received_at, processed_at)
        values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now(), now())`;
      const values = (overrides = {}) => [
        overrides.company ?? "company-a",
        overrides.producer ?? "billing",
        overrides.consumer ?? "warranty",
        overrides.messageId ?? "message-1",
        overrides.topic ?? "billing.warranty-grant-requested",
        overrides.payloadVersion ?? 1,
        overrides.fingerprint ?? "a".repeat(64),
        overrides.status ?? "processed",
        overrides.result ?? '{"outcome":"grant","grantId":"grant-1"}',
      ];

      await client.query(insert, values());
      await expectSqlError(client, insert, values(), (error) => {
        assert.equal(error.code, "23505");
        assert.equal(error.constraint, "inbox_message_pkey");
        return true;
      });
      await expectSqlError(
        client,
        insert,
        values({ messageId: "bad-fingerprint", fingerprint: "xyz" }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "inbox_message_fingerprint_check");
          return true;
        },
      );
      await expectSqlError(
        client,
        insert,
        values({ messageId: "bad-status", status: "pending" }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "inbox_message_status_check");
          return true;
        },
      );
      await expectSqlError(
        client,
        insert,
        values({ messageId: "bad-version", payloadVersion: 0 }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "inbox_message_payload_version_check");
          return true;
        },
      );
      await expectSqlError(
        client,
        insert,
        values({ messageId: "bad-result", result: "[]" }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "inbox_message_result_check");
          return true;
        },
      );
      await expectSqlError(
        client,
        insert,
        values({ messageId: "bad-producer", producer: " " }),
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "inbox_message_text_check");
          return true;
        },
      );

      await expectSqlError(
        client,
        "update warranty.inbox_message set status = 'ignored' where message_id = 'message-1'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );
      await expectSqlError(
        client,
        "delete from warranty.inbox_message where message_id = 'message-1'",
        [],
        (error) => {
          assert.equal(error.code, "55000");
          assert.match(error.message, /immutable/);
          return true;
        },
      );
    });
  });
});

async function parityScenario(store) {
  const policyCommands = new PolicyCommands(store, { idGenerator: createIds("policy") });
  const commands = new WarrantyFactCommands(store, {
    idGenerator: createIds("fact"),
    clock: fixedClock(),
  });
  const grantCommands = new GrantCommands(store, {
    idGenerator: createIds("grant"),
    clock: fixedClock(),
  });
  const grantQueries = new GrantQueries(store);

  const quantityEnvelope = quantityDeliveryEnvelope({}, { messageId: "parity-quantity" });
  const quantity = await commands.consumeBillingFact(quantityEnvelope);
  const quantityReplay = await commands.consumeBillingFact(quantityEnvelope);
  const unit = await commands.consumeBillingFact(
    unitDeliveryEnvelope({}, { messageId: "parity-unit" }),
  );
  const receipt = await commands.consumeBillingFact(
    goodsReceiptEnvelope({}, { messageId: "parity-receipt" }),
  );
  const returned = await commands.consumeBillingFact(
    customerReturnEnvelope({}, { messageId: "parity-return" }),
  );
  const nullDate = await commands.consumeBillingFact(
    quantityDeliveryEnvelope(
      { deliveryId: "del-null", sourceLineId: "l-null", occurredAt: null },
      { messageId: "parity-null-date" },
    ),
  );
  const policyRefEnvelope = quantityDeliveryEnvelope(
    {
      deliveryId: "del-ref",
      sourceLineId: "l-ref",
      warrantyPolicy: policyReference("quantity"),
    },
    { messageId: "parity-policy-ref" },
  );
  const pendingPolicy = await commands.consumeBillingFact(policyRefEnvelope).then(
    () => "resolved",
    (error) => `${error.name}:${error.classification}`,
  );
  await policyCommands.createPolicy(policyInput({ id: "pol-ref", name: "Ref policy" }));
  await policyCommands.createPolicySnapshot({ policyId: "pol-ref", tracking: "quantity" });
  const resolvedPolicy = await commands.consumeBillingFact(policyRefEnvelope);
  const conflict = await commands
    .consumeBillingFact(
      quantityDeliveryEnvelope({ quantity: "2" }, { messageId: quantityEnvelope.messageId }),
    )
    .then(
      () => "resolved",
      (error) => `${error.name}:${error.code}`,
    );

  const invoicePolicy = await policyCommands.createPolicy(
    policyInput({ id: "pol-invoice", startsOn: "invoice", term: { length: 1, unit: "month" } }),
  );
  await policyCommands.createPolicySnapshot({
    policyId: invoicePolicy.id,
    tracking: "quantity",
  });
  await grantCommands.registerGrant({
    id: "parity-invoice-grant",
    direction: "issued",
    subject: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
    counterpartyId: "counterparty-1",
    snapshot: {
      source: "policy",
      policyId: invoicePolicy.id,
      policyVersion: 1,
      tracking: "quantity",
    },
    sourceFact: {
      producer: "billing",
      factKind: "product-delivery",
      factId: "delivery-invoice",
      sourceDocumentId: "sale-invoice",
      sourceLineId: "l1",
    },
    recordedAt: "2026-04-01T10:00:00.000Z",
  });
  const invoiceCoverage = await grantCommands.activateFromInvoiceFact({
    grantId: "parity-invoice-grant",
    factId: "invoice-1",
    sourceDocumentId: "sale-invoice",
    sourceLineId: "l1",
    occurredAt: "2026-04-05T12:00:00.000Z",
    slice: { kind: "quantity", sellableId: "sellable-1", quantity: "2.50" },
    idempotencyKey: "warranty:invoice:invoice-1:parity-invoice-grant",
  });

  const grants = await grantQueries.listGrants();
  const inbox = {};
  for (const identity of [
    { messageId: "parity-quantity" },
    { messageId: "parity-unit" },
    { messageId: "parity-receipt" },
    { messageId: "parity-return" },
    { messageId: "parity-null-date" },
    { messageId: "parity-policy-ref" },
  ]) {
    const record = await store.inbox.find({
      producer: "billing",
      consumer: "warranty",
      messageId: identity.messageId,
    });
    inbox[identity.messageId] = {
      status: record.status,
      payloadVersion: record.payloadVersion,
      payloadFingerprint: record.payloadFingerprint,
      result: record.result,
      receivedAt: record.receivedAt.toISOString(),
      processedAt: record.processedAt.toISOString(),
    };
  }

  return {
    quantity,
    quantityReplay,
    unit,
    receipt,
    returned,
    nullDate,
    pendingPolicy,
    resolvedPolicy,
    conflict,
    invoiceCoverage,
    grants,
    inbox,
  };
}

test("warranty postgres inbox: matches the in-memory adapter on the same billing fact scenario", async () => {
  await withDatabase(async (_admin, app) => {
    const memoryStore = new InMemoryWarrantyPolicyStore(
      new CompanyScope("company-a", "scope-actor"),
    );
    const postgresStore = new PostgresWarrantyPolicyStore(app, {
      companyId: "company-a",
      actorId: "scope-actor",
    });
    const memory = await parityScenario(memoryStore);
    const postgres = await parityScenario(postgresStore);
    assert.deepEqual(postgres, memory);
  });
});
