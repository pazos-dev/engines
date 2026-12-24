import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/billing-core";

import { BillingDb, PgSession } from "../dist/index.js";
import { appRole, appUrl, withDatabase } from "./support/database.mjs";

function scopeOf(companyId) {
  return CompanyScope.from({ companyId });
}

test("RLS: isolates companies on a reused pool connection including equal ids", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const session = new PgSession(app);
      const db = BillingDb.fromSession(session);
      const a = scopeOf("company-a");
      const b = scopeOf("company-b");

      await db.unitOfWork.run(a, async () => {
        await db.outbox.enqueue({
          id: "msg-1",
          topic: "invoice-issued",
          aggregateId: "doc-1",
          idempotencyKey: "invoice:doc-1:issued",
          payload: { payloadVersion: 1, side: "A" },
        });
        const claim = await db.idempotency.claim({
          scope: "company-a",
          operation: "issue-document",
          key: "k-1",
          fingerprint: "fp-a",
        });
        assert.equal(claim.status, "acquired");
        assert.equal(
          await db.idempotency.complete({
            scope: "company-a",
            operation: "issue-document",
            key: "k-1",
            claimId: claim.claimId,
            result: { side: "A" },
          }),
          true,
        );
      });

      await db.unitOfWork.run(b, async () => {
        await db.outbox.enqueue({
          id: "msg-1",
          topic: "invoice-issued",
          aggregateId: "doc-1",
          idempotencyKey: "invoice:doc-1:issued",
          payload: { payloadVersion: 1, side: "B" },
        });
        const claim = await db.idempotency.claim({
          scope: "company-b",
          operation: "issue-document",
          key: "k-1",
          fingerprint: "fp-b",
        });
        assert.equal(claim.status, "acquired");
        assert.equal(
          await db.idempotency.complete({
            scope: "company-b",
            operation: "issue-document",
            key: "k-1",
            claimId: claim.claimId,
            result: { side: "B" },
          }),
          true,
        );
      });

      const readMessages = (companyScope) =>
        db.unitOfWork.run(companyScope, () =>
          db.session.query("select company_id, payload from billing.outbox_message"),
        );

      const rowsA = await readMessages(a);
      assert.deepEqual(
        rowsA.rows.map((row) => [row.company_id, row.payload.side]),
        [["company-a", "A"]],
      );
      const rowsB = await readMessages(b);
      assert.deepEqual(
        rowsB.rows.map((row) => [row.company_id, row.payload.side]),
        [["company-b", "B"]],
      );
      const rowsAgainA = await readMessages(a);
      assert.deepEqual(
        rowsAgainA.rows.map((row) => row.payload.side),
        ["A"],
      );

      const replayA = await db.unitOfWork.run(a, () =>
        db.idempotency.claim({
          scope: "company-a",
          operation: "issue-document",
          key: "k-1",
          fingerprint: "fp-a",
        }),
      );
      assert.equal(replayA.status, "replayed");
      assert.deepEqual(replayA.result, { side: "A" });

      const all = await admin.query(
        "select company_id, count(*)::int as count from billing.outbox_message group by company_id order by company_id",
      );
      assert.deepEqual(all.rows, [
        { company_id: "company-a", count: 1 },
        { company_id: "company-b", count: 1 },
      ]);

      const probe = await app.connect();
      try {
        const setting = await probe.query(
          "select current_setting('app.company_id', true) as company",
        );
        assert.notEqual(setting.rows[0].company, "company-a");
        assert.notEqual(setting.rows[0].company, "company-b");
      } finally {
        probe.release();
      }

      // Alternancia despues de un rollback: la conexion reutilizada no conserva el ambito anterior.
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, async () => {
            await db.inbox.record({
              producer: "billing",
              consumer: "accounting",
              messageId: "rolled-back",
            });
            throw new Error("rollback the company scope");
          }),
        /rollback the company scope/,
      );
      const afterRollback = await db.unitOfWork.run(b, () =>
        db.session.query("select company_id from billing.outbox_message"),
      );
      assert.deepEqual(
        afterRollback.rows.map((row) => row.company_id),
        ["company-b"],
      );
    },
    { appOptions: { max: 1 } },
  );
});

test("RLS: denies reads and writes without a company context and rejects cross-company rows", async () => {
  await withDatabase(async ({ app }) => {
    const session = new PgSession(app);
    const db = BillingDb.fromSession(session);
    const a = scopeOf("company-a");

    const probe = await app.connect();
    try {
      for (const table of [
        "billing.idempotency_keys",
        "billing.outbox_message",
        "billing.outbox_delivery",
        "billing.inbox_message",
      ]) {
        const counted = await probe.query(`select count(*)::int as count from ${table}`);
        assert.equal(counted.rows[0].count, 0, `${table} without context`);
      }
      await assert.rejects(
        probe.query(
          `insert into billing.inbox_message (company_id, producer, consumer, message_id)
           values ('company-a', 'billing', 'c', 'm')`,
        ),
        (error) => error.code === "42501",
      );
    } finally {
      probe.release();
    }

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.session.query(
            `insert into billing.inbox_message (company_id, producer, consumer, message_id)
             values ('company-b', 'billing', 'c', 'm')`,
          ),
        ),
      (error) => error.code === "42501",
    );

    // Relacion cruzada entre empresas: la FK compuesta no encuentra el padre de la empresa A.
    await db.unitOfWork.run(scopeOf("company-b"), () =>
      db.outbox.enqueue({
        id: "only-b",
        topic: "invoice-issued",
        aggregateId: "doc-b",
        idempotencyKey: "invoice:doc-b:issued",
        payload: { payloadVersion: 1 },
      }),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.session.query(
            `insert into billing.outbox_delivery (company_id, producer, message_id, consumer)
             values ($1, $2, $3, $4)`,
            ["company-a", "billing", "only-b", "consumer"],
          ),
        ),
      (error) => error.code === "23503",
    );
  });
});

test("RLS: the application role is neither owner nor BYPASSRLS and the coordinator sees all companies", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const db = BillingDb.fromSession(session);
    const a = scopeOf("company-a");
    const b = scopeOf("company-b");

    await db.unitOfWork.run(a, () =>
      db.outbox.enqueue({
        id: "msg-a",
        topic: "invoice-issued",
        aggregateId: "doc-a",
        idempotencyKey: "invoice:doc-a:issued",
        payload: { payloadVersion: 1 },
      }),
    );
    await db.unitOfWork.run(b, () =>
      db.outbox.enqueue({
        id: "msg-b",
        topic: "invoice-issued",
        aggregateId: "doc-b",
        idempotencyKey: "invoice:doc-b:issued",
        payload: { payloadVersion: 1 },
      }),
    );

    const role = await admin.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
      [appRole],
    );
    assert.equal(role.rows[0].rolsuper, false);
    assert.equal(role.rows[0].rolbypassrls, false);

    for (const table of [
      "idempotency_keys",
      "outbox_message",
      "outbox_delivery",
      "inbox_message",
    ]) {
      const owner = await admin.query(
        "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
        [table],
      );
      assert.notEqual(owner.rows[0].tableowner, appRole);
    }

    const coordinator = await admin.connect();
    try {
      await coordinator.query("set session authorization erp_outbox_coordinator");
      const { rows } = await coordinator.query(
        "select company_id, count(*)::int as count from billing.outbox_message group by company_id order by company_id",
      );
      assert.deepEqual(rows, [
        { company_id: "company-a", count: 1 },
        { company_id: "company-b", count: 1 },
      ]);
      await coordinator.query("reset session authorization");
    } finally {
      coordinator.release();
    }
  });
});

test("sessions: nested transactions join the outer one, reject rescoping, and shared sessions roll back together", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const left = BillingDb.fromSession(session);
    const right = BillingDb.fromSession(session);
    const a = scopeOf("company-a");
    const b = scopeOf("company-b");

    await assert.rejects(
      () =>
        left.unitOfWork.run(a, async () => {
          await left.outbox.enqueue({
            id: "msg-1",
            topic: "invoice-issued",
            aggregateId: "doc-1",
            idempotencyKey: "invoice:doc-1:issued",
            payload: { payloadVersion: 1 },
          });
          await right.unitOfWork.run(a, async () => {
            await right.inbox.record({
              producer: "billing",
              consumer: "accounting",
              messageId: "msg-1",
            });
          });
          await assert.rejects(
            () => left.unitOfWork.run(b, async () => undefined),
            (error) => error.name === "CompanyScopeMismatchError",
          );
          throw new Error("outer failed");
        }),
      /outer failed/,
    );

    const afterRollback = await admin.query(
      "select (select count(*)::int from billing.outbox_message) as messages, (select count(*)::int from billing.inbox_message) as inbox",
    );
    assert.deepEqual(afterRollback.rows[0], { messages: 0, inbox: 0 });

    await left.unitOfWork.run(a, async () => {
      await left.outbox.enqueue({
        id: "msg-1",
        topic: "invoice-issued",
        aggregateId: "doc-1",
        idempotencyKey: "invoice:doc-1:issued",
        payload: { payloadVersion: 1 },
      });
      await right.unitOfWork.run(a, async () => {
        await right.inbox.record({
          producer: "billing",
          consumer: "accounting",
          messageId: "msg-1",
        });
      });
    });

    const afterCommit = await admin.query(
      "select (select count(*)::int from billing.outbox_message) as messages, (select count(*)::int from billing.inbox_message) as inbox",
    );
    assert.deepEqual(afterCommit.rows[0], { messages: 1, inbox: 1 });

    await assert.rejects(
      () => left.unitOfWork.run({ companyId: "" }, async () => undefined),
      (error) => error.name === "InvalidCompanyIdError",
    );
    await assert.rejects(
      () =>
        left.inbox.record({
          producer: "billing",
          consumer: "accounting",
          messageId: "outside",
        }),
      (error) => error.name === "CompanyScopeRequiredError",
    );

    const owned = BillingDb.connect({ connectionString: appUrl() });
    await owned.unitOfWork.run(a, () =>
      owned.inbox.record({
        producer: "billing",
        consumer: "accounting",
        messageId: "owned-connection",
      }),
    );
    await owned.close();
    await owned.close();
  });
});

test("sessions: rollback discards effect, idempotency key and outbox together", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const db = BillingDb.fromSession(session);
    const a = scopeOf("company-a");
    const parts = {
      scope: "company-a",
      operation: "issue-document",
      key: "k-1",
    };

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, async () => {
          const claim = await db.idempotency.claim({
            ...parts,
            fingerprint: "fp-1",
          });
          assert.equal(claim.status, "acquired");
          assert.equal(
            await db.idempotency.complete({
              ...parts,
              claimId: claim.claimId,
              resultRef: "inv-1",
              result: { number: 1 },
            }),
            true,
          );
          await db.outbox.enqueue({
            id: "msg-1",
            topic: "invoice-issued",
            aggregateId: "inv-1",
            idempotencyKey: "invoice:inv-1:issued",
            payload: { payloadVersion: 1 },
          });
          await db.outbox.addDelivery({ messageId: "msg-1", consumer: "accounting" });
          assert.equal(
            await db.inbox.record({
              producer: "billing",
              consumer: "accounting",
              messageId: "msg-1",
            }),
            true,
          );
          throw new Error("effect failed");
        }),
      /effect failed/,
    );

    const counts = await admin.query(
      `select (select count(*)::int from billing.idempotency_keys) as keys,
              (select count(*)::int from billing.outbox_message) as messages,
              (select count(*)::int from billing.outbox_delivery) as deliveries,
              (select count(*)::int from billing.inbox_message) as inbox`,
    );
    assert.deepEqual(counts.rows[0], { keys: 0, messages: 0, deliveries: 0, inbox: 0 });

    const retried = await db.unitOfWork.run(a, () =>
      db.idempotency.claim({
        ...parts,
        fingerprint: "fp-1",
      }),
    );
    assert.equal(retried.status, "acquired");
  });
});
