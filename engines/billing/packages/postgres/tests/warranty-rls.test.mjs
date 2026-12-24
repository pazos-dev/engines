import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentCommands } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { appRole, withDatabase } from "./support/database.mjs";
import { createFakeStock } from "./support/fulfillment.mjs";
import { dec } from "./support/sales.mjs";
import {
  confirmedServiceSale,
  serviceDeliveryInput,
  stockContext,
  warrantyLine,
} from "./support/warranty.mjs";

const TABLES = ["deliveries", "delivery_lines", "goods_receipt_lines", "return_lines"];

test("warranty RLS: isolates unit collections, denies empty scope and rejects cross-tenant FKs", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      const policy = { policyId: "pol-unit", tracking: "unit" };
      const saleLine = (description) =>
        warrantyLine("10.00", {
          lineId: "s1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec("1"),
          warrantyPolicy: policy,
          description,
        });
      await confirmedServiceSale(db, a, {
        id: "sale-shared",
        lines: [saleLine("A")],
      });
      await confirmedServiceSale(db, b, {
        id: "sale-shared",
        lines: [saleLine("B")],
      });
      await confirmedServiceSale(db, b, {
        id: "sale-b-only",
        lines: [saleLine("B-only")],
      });
      const occurredA = new Date("2026-06-01T00:00:00.000Z");
      const occurredB = new Date("2026-06-02T00:00:00.000Z");
      await db.unitOfWork.run(a, () =>
        FulfillmentCommands.registerDelivery(stockContext(db, createFakeStock()), "sale-shared", {
          ...serviceDeliveryInput({ id: "del-shared", unitIds: ["a-u1"], occurredAt: occurredA }),
        }),
      );
      await db.unitOfWork.run(b, () =>
        FulfillmentCommands.registerDelivery(stockContext(db, createFakeStock()), "sale-shared", {
          ...serviceDeliveryInput({ id: "del-shared", unitIds: ["b-u1"], occurredAt: occurredB }),
        }),
      );

      const deliveryA = await db.unitOfWork.run(a, () => db.deliveryReader.findById("del-shared"));
      assert.equal(deliveryA.occurredAt.toISOString(), occurredA.toISOString());
      assert.deepEqual(deliveryA.lines[0].unitIds, ["a-u1"]);
      const deliveryB = await db.unitOfWork.run(b, () => db.deliveryReader.findById("del-shared"));
      assert.equal(deliveryB.occurredAt.toISOString(), occurredB.toISOString());
      assert.deepEqual(deliveryB.lines[0].unitIds, ["b-u1"]);
      const linesA = await db.unitOfWork.run(a, () =>
        db.session.query(
          "select unit_ids from billing.delivery_lines where delivery_id = 'del-shared'",
        ),
      );
      assert.deepEqual(linesA.rows[0].unit_ids, ["a-u1"]);

      const probe = await app.connect();
      try {
        for (const table of TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.delivery_lines
               (company_id, delivery_id, sale_id, sale_line_id, position, quantity,
                warehouse_id, line_kind, unit_ids)
             values ('company-a', 'del-shared', 'sale-shared', 's1', 0, 1, null, 'service',
                     '["a-u1"]'::jsonb)`,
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
              `insert into billing.deliveries (company_id, id, sale_id)
               values ('company-a', 'del-cross', 'sale-b-only')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.deliveries (company_id, id, sale_id)
               values ('company-b', 'del-foreign', 'sale-shared')`,
            ),
          ),
        (error) => error.code === "42501",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.delivery_lines
                 (company_id, delivery_id, sale_id, sale_line_id, position, quantity,
                  warehouse_id, line_kind, unit_ids)
               values ('company-a', 'del-shared', 'sale-b-only', 'missing-line', 1, 1, null,
                       'service', '["x"]'::jsonb)`,
            ),
          ),
        (error) => error.code === "23503",
      );

      const role = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolsuper, false);
      assert.equal(role.rows[0].rolbypassrls, false);
      for (const table of TABLES) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { appOptions: { max: 1 } },
  );
});
