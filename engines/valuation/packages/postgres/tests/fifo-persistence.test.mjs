import test from "node:test";
import assert from "node:assert/strict";

import { PgValuationDb } from "../dist/index.js";
import { withCompanyClient, withDatabase } from "./support/database.mjs";
import {
  USD,
  createPgEnvironment,
  deterministicClock,
  deterministicIds,
  entryDto,
  issueDto,
  money,
} from "./support/environment.mjs";

async function layerRows(app, companyId, articleId = "article-1", warehouseId = "warehouse-1") {
  return withCompanyClient(app, companyId, async (client) => {
    const result = await client.query(
      `select id, xmin::text as xmin, remaining_quantity, remaining_cost_minor_units
         from valuation.cost_layers
        where company_id = $1 and article_id = $2 and warehouse_id = $3
        order by sequence asc`,
      [companyId, articleId, warehouseId],
    );
    return result.rows;
  });
}

test("fifo persistence: issuing one unit updates only the consumed layer and leaves untouched rows unrewritten", async () => {
  await withDatabase(async (app) => {
    const db = PgValuationDb.fromPool(app, {
      clock: deterministicClock(),
      idGenerator: deterministicIds("fifo-diff"),
    });
    try {
      const environment = createPgEnvironment(db, { companyId: "company-a" });
      await environment.commands.setCurrency(USD);
      await environment.commands.setConfig({ method: "fifo" });

      const layerCount = 60;
      const base = Date.parse("2026-01-01T00:00:00.000Z");
      for (let index = 0; index < layerCount; index += 1) {
        await environment.commands.recordEntry(
          entryDto({
            source: { kind: "purchase", referenceId: `purchase-layer-${index}` },
            quantity: "1",
            documentMoney: money("1.00"),
            occurredAt: new Date(base + index * 60_000).toISOString(),
          }),
        );
      }

      const before = await layerRows(app, "company-a");
      assert.equal(before.length, layerCount);

      const issueTime = new Date(base + layerCount * 60_000).toISOString();
      await environment.commands.recordIssue(
        issueDto({
          source: { kind: "movement", referenceId: "sale-one-unit" },
          quantity: "1",
          occurredAt: issueTime,
        }),
      );

      const after = await layerRows(app, "company-a");
      assert.equal(after.length, layerCount);
      assert.equal(after[0].id, before[0].id);
      assert.equal(before[0].remaining_quantity, "1");
      assert.equal(after[0].remaining_quantity, "0");
      assert.equal(after[0].remaining_cost_minor_units, "0");
      assert.notEqual(after[0].xmin, before[0].xmin, "consumed layer must be updated");
      for (let index = 1; index < layerCount; index += 1) {
        assert.equal(after[index].id, before[index].id);
        assert.equal(
          after[index].xmin,
          before[index].xmin,
          `untouched layer ${index} must keep its xmin`,
        );
        assert.equal(after[index].remaining_quantity, before[index].remaining_quantity);
        assert.equal(
          after[index].remaining_cost_minor_units,
          before[index].remaining_cost_minor_units,
        );
      }

      const unit = await environment.queries.unitCost({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(unit.quantity, "59");
      assert.deepEqual(unit.value, money("59.00"));
      assert.equal(unit.unitCost, "1.000000000000");
      const layers = await environment.queries.costLayers({
        articleId: "article-1",
        warehouseId: "warehouse-1",
      });
      assert.equal(layers.length, layerCount);
      assert.equal(layers[0].remainingQuantity, "0");
      assert.deepEqual(layers[0].remainingCost, money("0.00"));
      assert.equal(layers[1].remainingQuantity, "1");
      assert.deepEqual(layers[1].remainingCost, money("1.00"));

      const afterIssue = await layerRows(app, "company-a");
      await environment.commands.recordEntry(
        entryDto({
          source: { kind: "purchase", referenceId: "purchase-layer-appended" },
          quantity: "1",
          documentMoney: money("1.00"),
          occurredAt: new Date(base + (layerCount + 1) * 60_000).toISOString(),
        }),
      );
      const afterAppend = await layerRows(app, "company-a");
      assert.equal(afterAppend.length, layerCount + 1);
      for (let index = 0; index < layerCount; index += 1) {
        assert.equal(
          afterAppend[index].xmin,
          afterIssue[index].xmin,
          `append must not rewrite existing layer ${index}`,
        );
      }
      assert.equal(afterAppend[layerCount].remaining_quantity, "1");
    } finally {
      await db.close();
    }
  });
});
