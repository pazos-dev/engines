import assert from "node:assert/strict";
import test from "node:test";

import { FulfillmentCommands, FulfillmentError, FulfillmentQueries } from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import {
  createFakeStock,
  dec,
  deliveredStockSale,
  receivedPurchase,
  returnContext,
  returnInput,
} from "./support/returns.mjs";

test("returns postgres: customer and supplier returns persist, replay, emit outbox and adjust cost", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const stock = createFakeStock();
    await deliveredStockSale(db, a, stock, {
      id: "sale-1",
      quantity: dec("3"),
      delivered: dec("2"),
    });
    const context = returnContext(db, stock);
    const customer = returnInput({
      id: "ret-c-1",
      direction: "customer",
      saleId: "sale-1",
      quantity: dec("1"),
      destination: "quarantine",
      occurredAt: new Date("2026-03-20T00:00:00.000Z"),
    });
    const created = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(context, customer),
    );
    assert.equal(created.id, "ret-c-1");
    assert.equal(created.direction, "customer");
    assert.equal(created.lines[0].destination, "quarantine");
    const replay = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(context, customer),
    );
    assert.equal(replay.id, "ret-c-1");
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FulfillmentCommands.registerReturn(context, {
            ...customer,
            lines: [{ ...customer.lines[0], quantity: dec("2") }],
          }),
        ),
      (error) => error instanceof FulfillmentError && error.name === "ReturnConflictError",
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          FulfillmentCommands.registerReturn(
            context,
            returnInput({ id: "ret-over", quantity: dec("2") }),
          ),
        ),
      (error) => error instanceof FulfillmentError && error.name === "OverReturnError",
    );

    const page = await db.unitOfWork.run(a, () =>
      FulfillmentQueries.listReturns(db.returnReader, {
        limit: 1,
        direction: "customer",
        saleId: "sale-1",
      }),
    );
    assert.deepEqual(
      page.items.map((entry) => entry.id),
      ["ret-c-1"],
    );
    assert.equal(page.nextCursor, null);

    await receivedPurchase(db, a, stock, {
      id: "purchase-1",
      quantity: dec("3"),
      received: dec("3"),
      price: "10.00",
    });
    const supplier = returnInput({
      id: "ret-s-1",
      direction: "supplier",
      purchaseId: "purchase-1",
      quantity: dec("1"),
      destination: "supplier",
      reason: "defective",
    });
    const returnedSupplier = await db.unitOfWork.run(a, () =>
      FulfillmentCommands.registerReturn(context, supplier),
    );
    assert.equal(returnedSupplier.direction, "supplier");
    assert.equal(returnedSupplier.lines[0].destination, "supplier");

    const rows = await admin.query(
      `select
         (select count(*)::int from billing.returns where company_id = 'company-a') as returns,
         (select count(*)::int from billing.return_lines where company_id = 'company-a') as lines,
         (select returned_quantity::text from billing.sale_line_return_totals
           where company_id = 'company-a' and sale_id = 'sale-1' and sale_line_id = 'l1') as sale_returned,
         (select returned_quantity::text from billing.purchase_line_return_totals
           where company_id = 'company-a' and purchase_id = 'purchase-1' and purchase_line_id = 'l1') as purchase_returned,
         (select count(*)::int from billing.outbox_message
           where company_id = 'company-a' and topic = 'billing.return-completed') as completed`,
    );
    assert.deepEqual(rows.rows[0], {
      returns: 2,
      lines: 2,
      sale_returned: "1",
      purchase_returned: "1",
      completed: 2,
    });
    const costRow = await admin.query(
      `select payload from billing.outbox_message
        where company_id = 'company-a' and topic = 'billing.cost-recorded'
          and id = 'cost-recorded:return:ret-s-1'`,
    );
    assert.equal(costRow.rows.length, 1);
    assert.equal(costRow.rows[0].payload.kind, "supplier-return");
    assert.equal(costRow.rows[0].payload.delta.minorUnits, "-1000");
    const stockMovement = stock.movements().find((entry) => entry.reference === "ret-s-1");
    assert.equal(stockMovement.direction, "supplier");
    assert.equal(stockMovement.reason, "defective");
  });
});
