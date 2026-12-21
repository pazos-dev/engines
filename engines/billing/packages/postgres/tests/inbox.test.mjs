import test from "node:test";
import assert from "node:assert/strict";

import { CompanyScope } from "@pazos-dev/billing-core";

import { BillingDb, PgSession } from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

function scopeOf(companyId) {
  return CompanyScope.from({ companyId });
}

test("inbox: deduplicates by company, producer, consumer and message id", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const db = BillingDb.fromSession(session);
    const a = scopeOf("company-a");
    const b = scopeOf("company-b");
    const message = { producer: "billing", consumer: "accounting", messageId: "msg-1" };

    const first = await db.unitOfWork.run(a, () => db.inbox.record(message));
    const duplicate = await db.unitOfWork.run(a, () => db.inbox.record(message));
    assert.equal(first, true);
    assert.equal(duplicate, false);

    assert.equal(
      await db.unitOfWork.run(a, () => db.inbox.record({ ...message, producer: "inventory" })),
      true,
    );
    assert.equal(
      await db.unitOfWork.run(a, () => db.inbox.record({ ...message, consumer: "treasury" })),
      true,
    );
    assert.equal(await db.unitOfWork.run(b, () => db.inbox.record(message)), true);

    const count = await admin.query("select count(*)::int as count from billing.inbox_message");
    assert.equal(count.rows[0].count, 4);

    const own = await db.unitOfWork.run(a, () =>
      db.session.query(
        "select producer, consumer, message_id from billing.inbox_message order by producer, consumer, message_id",
      ),
    );
    assert.deepEqual(own.rows, [
      { producer: "billing", consumer: "accounting", message_id: "msg-1" },
      { producer: "billing", consumer: "treasury", message_id: "msg-1" },
      { producer: "inventory", consumer: "accounting", message_id: "msg-1" },
    ]);
  });
});

test("inbox: a rolled back effect leaves no inbox row and the retry is accepted", async () => {
  await withDatabase(async ({ admin, app }) => {
    const session = new PgSession(app);
    const db = BillingDb.fromSession(session);
    const a = scopeOf("company-a");
    const message = { producer: "billing", consumer: "accounting", messageId: "msg-rollback" };

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, async () => {
          assert.equal(await db.inbox.record(message), true);
          throw new Error("consumer failed");
        }),
      /consumer failed/,
    );

    const count = await admin.query("select count(*)::int as count from billing.inbox_message");
    assert.equal(count.rows[0].count, 0);

    assert.equal(await db.unitOfWork.run(a, () => db.inbox.record(message)), true);

    await assert.rejects(
      () => db.inbox.record(message),
      (error) => error.name === "CompanyScopeRequiredError",
    );
  });
});
