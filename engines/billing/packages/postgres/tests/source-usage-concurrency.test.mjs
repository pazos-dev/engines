import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceError } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { confirmedSale, consume, createDraft, invoiceDraft } from "./support/invoicing.mjs";
import { dec } from "./support/sales.mjs";

test("source usage postgres: concurrent consumption cannot over-invoice a source line", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-1", { quantity: dec("3") });

      const draft = await createDraft(db, a, invoiceDraft({ id: "inv-draft", quantity: dec("1") }));
      assert.equal(draft.id, "inv-draft");
      const draftRows = await admin.query(
        "select count(*)::int as count from billing.source_line_usage",
      );
      assert.equal(draftRows.rows[0].count, 0, "draft creation never consumes usage");

      const race = await Promise.allSettled([
        consume(db, a, [
          { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("2") },
        ]),
        consume(db, a, [
          { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("2") },
        ]),
      ]);
      const fulfilled = race.filter((entry) => entry.status === "fulfilled");
      const rejected = race.filter((entry) => entry.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof InvoiceError);
      assert.equal(rejected[0].reason.name, "InvoiceSourceQuantityExceededError");

      const usage = await admin.query(
        `select quantity::text as quantity from billing.source_line_usage
          where source_id = 'sale-1' and source_line_id = 'l1'`,
      );
      assert.equal(usage.rows[0].quantity, "2");

      const rest = await consume(db, a, [
        { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("1") },
      ]);
      assert.equal(rest[0].quantity.toDecimal(), "1");
      await assert.rejects(
        () =>
          consume(db, a, [
            { sourceType: "sale", sourceId: "sale-1", sourceLineId: "l1", quantity: dec("0.01") },
          ]),
        (error) =>
          error instanceof InvoiceError && error.name === "InvoiceSourceQuantityExceededError",
      );
      await assert.rejects(
        () => createDraft(db, a, invoiceDraft({ id: "inv-over", quantity: dec("0.5") })),
        (error) =>
          error instanceof InvoiceError && error.name === "InvoiceSourceQuantityExceededError",
      );
    },
    { appOptions: { max: 5 } },
  );
});

test("source usage postgres: deterministic lock ordering avoids deadlocks across multiple sources", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      await confirmedSale(db, a, "sale-a", { quantity: dec("10") });
      await confirmedSale(db, a, "sale-b", { quantity: dec("10") });

      const results = await Promise.allSettled([
        consume(db, a, [
          { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("6") },
          { sourceType: "sale", sourceId: "sale-b", sourceLineId: "l1", quantity: dec("4") },
        ]),
        consume(db, a, [
          { sourceType: "sale", sourceId: "sale-b", sourceLineId: "l1", quantity: dec("6") },
          { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("4") },
        ]),
      ]);
      assert.deepEqual(
        results.map((entry) => entry.status),
        ["fulfilled", "fulfilled"],
      );
      const usage = await admin.query(
        `select source_id, quantity::text as quantity from billing.source_line_usage
          where source_id in ('sale-a', 'sale-b') order by source_id`,
      );
      assert.deepEqual(
        usage.rows.map((row) => [row.source_id, row.quantity]),
        [
          ["sale-a", "10"],
          ["sale-b", "10"],
        ],
      );
    },
    { appOptions: { max: 5 } },
  );
});
