import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands, FulfillmentQueries, SaleCommands } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { confirmedStockSale, createFakeStock, fulfillmentContext } from "./support/fulfillment.mjs";
import { dec, saleDto } from "./support/sales.mjs";
import {
  POLICY_QTY,
  POLICY_UNIT,
  confirmedServiceSale,
  confirmedWarrantyPurchase,
  stockContext,
  warrantyLine,
} from "./support/warranty.mjs";

test("warranty postgres: policy snapshots persist on sale and purchase lines", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await db.unitOfWork.run(a, () =>
      SaleCommands.create(
        db.saleWriter,
        saleDto({
          id: "sale-pol",
          lines: [
            warrantyLine("10.00", {
              lineId: "l1",
              kind: "service",
              sellableId: "svc-1",
              quantity: dec("1"),
              warrantyPolicy: POLICY_QTY,
            }),
          ],
        }),
      ),
    );
    const storedSale = await db.unitOfWork.run(a, () => db.saleReader.findById("sale-pol"));
    assert.deepEqual(storedSale.lines[0].warrantyPolicy, POLICY_QTY);
    assert.equal(Object.isFrozen(storedSale.lines[0].warrantyPolicy), true);
    assert.equal(Object.isFrozen(storedSale.lines[0].warrantyPolicy.term), true);

    await confirmedWarrantyPurchase(db, a, {
      id: "purchase-pol",
      quantity: dec("1"),
      warrantyPolicy: POLICY_UNIT,
    });
    const storedPurchase = await db.unitOfWork.run(a, () =>
      db.purchaseReader.findById("purchase-pol"),
    );
    assert.deepEqual(storedPurchase.lines[0].warrantyPolicy, POLICY_UNIT);
  });
});

test("warranty postgres: unit deliveries, service provision, constraints and keyset queries", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("8") });
    await confirmedStockSale(db, a, stock, {
      id: "sale-unit",
      lines: [
        warrantyLine("10.00", {
          lineId: "l1",
          kind: "product",
          sellableId: "prod-1",
          quantity: dec("3"),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
          warrantyPolicy: POLICY_UNIT,
        }),
        warrantyLine("10.00", {
          lineId: "l2",
          kind: "product",
          sellableId: "prod-2",
          quantity: dec("2"),
          stockEffect: { articleId: "art-1", warehouseId: "wh-1" },
          warrantyPolicy: POLICY_UNIT,
        }),
      ],
    });
    const occurredAt = new Date("2026-04-01T10:00:00.000Z");
    const productDelivery = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(fulfillmentContext(db, stock), "sale-unit", {
        id: "del-u",
        occurredAt,
        lines: [
          {
            saleLineId: "l1",
            quantity: dec("2"),
            warehouseId: "wh-1",
            unitIds: ["u1", "u2"],
          },
        ],
      }),
    );
    assert.deepEqual(productDelivery.lines[0].unitIds, ["u1", "u2"]);
    const warrantyRows = await admin.query(
      `select idempotency_key, aggregate_id, payload
         from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.warranty-grant-requested'
        order by idempotency_key`,
    );
    assert.deepEqual(
      warrantyRows.rows.map((row) => row.idempotency_key),
      ["warranty:product-delivery:del-u:l1:u1", "warranty:product-delivery:del-u:l1:u2"],
    );
    assert.equal(warrantyRows.rows[0].aggregate_id, "del-u");
    assert.deepEqual(warrantyRows.rows[0].payload, {
      payloadVersion: 1,
      eventKind: "product-delivery",
      sourceDocumentId: "sale-unit",
      sourceLineId: "l1",
      partyId: "party-1",
      sellableId: "prod-1",
      quantity: "1",
      unitIds: ["u1"],
      warrantyPolicy: POLICY_UNIT,
      occurredAt: occurredAt.toISOString(),
      deliveryId: "del-u",
    });
    const storedLine = await admin.query(
      `select line_kind, warehouse_id, unit_ids
         from billing.delivery_lines
        where company_id = 'company-a' and delivery_id = 'del-u'`,
    );
    assert.deepEqual(storedLine.rows[0], {
      line_kind: "product",
      warehouse_id: "wh-1",
      unit_ids: ["u1", "u2"],
    });

    for (const bad of [
      "values ('company-a', 'del-u', 'sale-unit', 'l2', 1, 2, 'wh-1', null, 'product', '[\"u1\",\"u1\"]'::jsonb)",
      "values ('company-a', 'del-u', 'sale-unit', 'l2', 1, 2, 'wh-1', null, 'product', '[\"u1\"]'::jsonb)",
      "values ('company-a', 'del-u', 'sale-unit', 'l2', 1, 2, null, null, 'product', null)",
      "values ('company-a', 'del-u', 'sale-unit', 'l2', 1, 2, 'wh-1', null, 'service', null)",
    ]) {
      const code = await db.unitOfWork.run(a, async () => {
        try {
          await db.session.query(
            `insert into billing.delivery_lines
               (company_id, delivery_id, sale_id, sale_line_id, position, quantity,
                warehouse_id, lots, line_kind, unit_ids)
             ${bad}`,
          );
          return null;
        } catch (error) {
          return error.code;
        }
      });
      assert.equal(code, "23514", bad);
    }

    const serviceSaleWithLines = await confirmedServiceSale(db, a, {
      id: "sale-svc-2",
      lines: [
        warrantyLine("10.00", {
          lineId: "s1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec("2"),
          warrantyPolicy: POLICY_QTY,
        }),
        warrantyLine("10.00", {
          lineId: "s2",
          kind: "manual-service",
          description: "install",
          quantity: dec("1"),
        }),
      ],
    });
    const unused = createFakeStock();
    const serviceDelivery = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerDelivery(stockContext(db, unused), serviceSaleWithLines.id, {
        id: "del-svc",
        occurredAt,
        lines: [
          { saleLineId: "s1", quantity: dec("2") },
          { saleLineId: "s2", quantity: dec("1") },
        ],
      }),
    );
    assert.equal(serviceDelivery.lines[0].kind, "service");
    assert.equal(serviceDelivery.lines[0].warehouseId, null);
    assert.equal(unused.movements().length, 0);
    const serviceLines = await admin.query(
      `select line_kind, warehouse_id, unit_ids
         from billing.delivery_lines
        where company_id = 'company-a' and delivery_id = 'del-svc'
        order by position asc`,
    );
    assert.deepEqual(serviceLines.rows, [
      { line_kind: "service", warehouse_id: null, unit_ids: null },
      { line_kind: "manual-service", warehouse_id: null, unit_ids: null },
    ]);
    const serviceEvent = await admin.query(
      `select idempotency_key, payload
         from billing.outbox_message
        where company_id = 'company-a' and id = 'warranty-grant-requested:service-delivery:del-svc:s1'`,
    );
    assert.equal(serviceEvent.rows[0].idempotency_key, "warranty:service-delivery:del-svc:s1");
    assert.equal(serviceEvent.rows[0].payload.eventKind, "service-delivery");
    assert.equal(serviceEvent.rows[0].payload.sellableId, "svc-1");
    assert.equal(serviceEvent.rows[0].payload.quantity, "2");
    assert.equal(serviceEvent.rows[0].payload.occurredAt, occurredAt.toISOString());

    const page1 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listDeliveries(db.deliveryReader, { limit: 1 }),
    );
    assert.deepEqual(
      page1.items.map((entry) => entry.id),
      ["del-svc"],
    );
    assert.equal(page1.nextCursor, "del-svc");
    const page2 = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listDeliveries(db.deliveryReader, {
        limit: 1,
        after: page1.nextCursor,
      }),
    );
    assert.deepEqual(
      page2.items.map((entry) => entry.id),
      ["del-u"],
    );
    assert.equal(page2.nextCursor, null);
  });
});
