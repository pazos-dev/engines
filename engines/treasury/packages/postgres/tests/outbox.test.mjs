import test from "node:test";
import assert from "node:assert/strict";

import { Account, Currency, OutboxError } from "@pazos-dev/treasury-core";

import { withDatabase } from "./support/database.mjs";
import { accountDto, createPostgresEnvironment } from "./support/environment.mjs";

const message = (id, overrides = {}) => ({
  producer: "treasury",
  messageId: `movement:payment:${id}:registered`,
  topic: "treasury.movement-registered",
  companyId: "company-a",
  aggregateId: id,
  idempotencyKey: `movement:payment:${id}:registered`,
  payloadVersion: 1,
  payload: { payloadVersion: 1, movementId: id },
  ...overrides,
});

test("outbox: message is atomic with the business effect and gone on rollback", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const scope = environment.scope;

    await assert.rejects(
      () =>
        environment.unitOfWork.run(scope, async (tx) => {
          await tx.accounts.insert(
            new Account({
              id: "rolled-back-account",
              kind: "cash",
              currency: Currency.create("USD", 2),
            }),
          );
          await tx.outbox.enqueue(message("rolled-back"));
          const inside = await admin.query(
            "select count(*)::int as count from treasury.outbox_message",
          );
          assert.equal(inside.rows[0].count, 0);
          throw new Error("business effect failed");
        }),
      /business effect failed/,
    );

    const afterRollback = await admin.query(
      `select (select count(*)::int from treasury.accounts) as accounts,
              (select count(*)::int from treasury.outbox_message) as outbox`,
    );
    assert.deepEqual(afterRollback.rows[0], { accounts: 0, outbox: 0 });

    await environment.unitOfWork.run(scope, async (tx) => {
      await tx.outbox.enqueue(message("committed"));
      const inside = await admin.query(
        "select count(*)::int as count from treasury.outbox_message",
      );
      assert.equal(inside.rows[0].count, 0);
    });

    const afterCommit = await admin.query(
      `select company_id, producer, id, topic, aggregate_id, idempotency_key, status,
              payload ->> 'payloadVersion' as payload_version
         from treasury.outbox_message`,
    );
    assert.deepEqual(afterCommit.rows, [
      {
        company_id: "company-a",
        producer: "treasury",
        id: "movement:payment:committed:registered",
        topic: "treasury.movement-registered",
        aggregate_id: "committed",
        idempotency_key: "movement:payment:committed:registered",
        status: "pending",
        payload_version: "1",
      },
    ]);
  });
});

test("outbox: validates versioned payloads and rejects duplicate facts", async () => {
  await withDatabase(async ({ app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const scope = environment.scope;

    await environment.unitOfWork.run(scope, (tx) => tx.outbox.enqueue(message("fact-1")));

    await assert.rejects(
      () => environment.unitOfWork.run(scope, (tx) => tx.outbox.enqueue(message("fact-1"))),
      (error) => {
        assert.ok(error instanceof OutboxError);
        assert.equal(error.code, "OUTBOX_DUPLICATE_MESSAGE");
        return true;
      },
    );
    await assert.rejects(
      () =>
        environment.unitOfWork.run(scope, (tx) =>
          tx.outbox.enqueue(
            message("fact-2", {
              topic: "treasury.movement-registered",
              idempotencyKey: message("fact-1").idempotencyKey,
            }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "OUTBOX_DUPLICATE_MESSAGE",
    );

    for (const [index, payload] of [
      { movementId: "missing-version" },
      { payloadVersion: 0 },
      { payloadVersion: 1.5 },
      { payloadVersion: "1" },
      { payloadVersion: null },
    ].entries()) {
      await assert.rejects(
        () =>
          environment.unitOfWork.run(scope, (tx) =>
            tx.outbox.enqueue(
              message(`invalid-${index}`, {
                payload,
              }),
            ),
          ),
        (error) => error instanceof OutboxError && error.code === "INVALID_OUTBOX_PAYLOAD",
        JSON.stringify(payload),
      );
    }
    await assert.rejects(
      () =>
        environment.unitOfWork.run(scope, (tx) =>
          tx.outbox.enqueue(
            message("mismatch", {
              payloadVersion: 2,
              payload: { payloadVersion: 1 },
            }),
          ),
        ),
      (error) => error instanceof OutboxError && error.code === "INVALID_OUTBOX_PAYLOAD",
    );
    await assert.rejects(
      () =>
        environment.unitOfWork.run(scope, (tx) =>
          tx.outbox.enqueue(message("wrong-company", { companyId: "company-b" })),
        ),
      (error) => error instanceof OutboxError && error.code === "INVALID_OUTBOX_REQUEST",
    );
  });
});

test("outbox: command writes business row, idempotency key and message in one commit", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const created = await environment.commands.registerAccount(
      accountDto({ kind: "bank", idempotencyKey: "outbox-account" }),
    );
    const counts = await admin.query(
      `select (select count(*)::int from treasury.accounts) as accounts,
              (select count(*)::int from treasury.idempotency_keys where status = 'completed') as keys,
              (select count(*)::int from treasury.outbox_message) as outbox`,
    );
    assert.deepEqual(counts.rows[0], { accounts: 1, keys: 1, outbox: 1 });
    const row = await admin.query(
      "select aggregate_id, topic, payload from treasury.outbox_message",
    );
    assert.equal(row.rows[0].aggregate_id, created.account.id);
    assert.equal(row.rows[0].topic, "treasury.account-registered");
    assert.equal(row.rows[0].payload.payloadVersion, 1);
    assert.equal(row.rows[0].payload.accountId, created.account.id);
  });
});

test("outbox: delivery rows are visible to the coordinator and isolated by company for the app", async () => {
  await withDatabase(async ({ admin, app }) => {
    const a = createPostgresEnvironment(app, { companyId: "company-a" });
    const b = createPostgresEnvironment(app, { companyId: "company-b" });
    await a.commands.registerAccount(accountDto({ idempotencyKey: "delivery-account-a" }));
    await b.commands.registerAccount(accountDto({ idempotencyKey: "delivery-account-b" }));

    const coordinator = await admin.connect();
    try {
      await coordinator.query("set session authorization erp_outbox_coordinator");
      await coordinator.query(
        `insert into treasury.outbox_delivery (company_id, producer, message_id, consumer)
         select company_id, producer, id, 'accounting' from treasury.outbox_message`,
      );
      const rows = await coordinator.query(
        `select company_id, count(*)::int as count
           from treasury.outbox_delivery
          group by company_id order by company_id`,
      );
      assert.deepEqual(rows.rows, [
        { company_id: "company-a", count: 1 },
        { company_id: "company-b", count: 1 },
      ]);
      await coordinator.query("reset session authorization");
    } finally {
      coordinator.release();
    }

    const seenByA = await a.unitOfWork.runRead(a.scope, () =>
      a.db.session.query(
        "select company_id, consumer from treasury.outbox_delivery order by company_id",
      ),
    );
    assert.deepEqual(seenByA.rows, [{ company_id: "company-a", consumer: "accounting" }]);
    const seenByB = await b.unitOfWork.runRead(b.scope, () =>
      b.db.session.query(
        "select company_id, consumer from treasury.outbox_delivery order by company_id",
      ),
    );
    assert.deepEqual(seenByB.rows, [{ company_id: "company-b", consumer: "accounting" }]);
  });
});

test("outbox: delivery FK rejects cross-company message references without rows", async () => {
  await withDatabase(async ({ admin, app }) => {
    const environment = createPostgresEnvironment(app, { companyId: "company-a" });
    const created = await environment.commands.registerAccount(
      accountDto({ idempotencyKey: "delivery-fk-account" }),
    );
    const messageRow = await admin.query(
      `select producer, id from treasury.outbox_message
        where company_id = 'company-a' and aggregate_id = $1`,
      [created.account.id],
    );
    assert.equal(messageRow.rowCount, 1);

    const before = await admin.query("select count(*)::int as count from treasury.outbox_delivery");
    await assert.rejects(
      admin.query(
        `insert into treasury.outbox_delivery (company_id, producer, message_id, consumer)
         values ('company-b', $1, $2, 'accounting')`,
        [messageRow.rows[0].producer, messageRow.rows[0].id],
      ),
      (error) => {
        assert.equal(error.code, "23503");
        return true;
      },
    );
    const after = await admin.query("select count(*)::int as count from treasury.outbox_delivery");
    assert.deepEqual(after.rows, before.rows);
  });
});
