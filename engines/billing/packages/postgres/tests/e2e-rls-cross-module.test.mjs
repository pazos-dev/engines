// Contrato e2e de aislamiento multiempresa sobre todas las tablas del schema con el rol real de
// aplicacion: lectura por ambito, denegacion sin ambito, FKs compuestas entre modulos y rol seguro.
import test from "node:test";
import assert from "node:assert/strict";

import {
  FulfillmentCommands,
  QuoteCommands,
  RoundingPolicy,
  RoundingPolicySetting,
} from "@pazos-dev/billing-core";

import { databaseFor, definition, scope, V1_FROM } from "./support/configuration.mjs";
import { appRole, withDatabase } from "./support/database.mjs";
import { setFiscalRequired } from "./support/e2e.mjs";
import {
  confirmedStockSale,
  createFakeStock,
  deliveryInput,
  fulfillmentContext,
  runWithStock,
} from "./support/fulfillment.mjs";
import {
  confirmedReceiptPurchase,
  goodsReceiptContext,
  receiptInput,
  receiptLine,
  runWithReceiptStock,
} from "./support/goods-receipts.mjs";
import {
  confirmedSale,
  createDraft,
  invoiceDraft,
  issueInvoice,
  registerSeries,
} from "./support/invoicing.mjs";
import { setMapping } from "./support/integration.mjs";
import { issueCreditNote, noteInput, registerNoteSeries } from "./support/notes.mjs";
import { returnContext, returnInput } from "./support/returns.mjs";
import { dec, money, quoteDto } from "./support/sales.mjs";

async function seedCompany(db, companyScope, tag) {
  const stock = createFakeStock();
  stock.seedStock({ articleId: "art-1", warehouseId: "wh-1", quantity: dec("10") });
  const purchaseStock = createFakeStock();
  await db.unitOfWork.run(companyScope, async () => {
    await db.taxDefinitions.register(
      definition({ id: `tax-${tag}`, version: 1, validFrom: V1_FROM }),
    );
    await db.roundingPolicies.set(new RoundingPolicySetting("sale", new RoundingPolicy()));
    await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "quote-shared" }));
    await db.outbox.enqueue({
      id: "msg-shared",
      topic: "billing.contract-probe",
      aggregateId: "probe",
      idempotencyKey: "probe:shared",
      payload: { payloadVersion: 1 },
    });
    await db.outbox.addDelivery({ messageId: "msg-shared", consumer: "host" });
    await db.inbox.record({
      producer: "billing",
      consumer: "host",
      messageId: "msg-shared",
    });
  });
  await db.unitOfWork.run(companyScope, async () => {
    const quote = await db.quoteReader.findById("quote-shared");
    const accepted = await QuoteCommands.send(db.quoteReader, db.quoteWriter, {
      quoteId: quote.id,
      expectedRevision: quote.revision,
    });
    await QuoteCommands.revise(db.quoteReader, db.quoteWriter, {
      quoteId: quote.id,
      expectedRevision: accepted.revision,
    });
  });
  await confirmedSale(db, companyScope, "sale-shared", { quantity: dec("2") });
  await confirmedReceiptPurchase(db, companyScope, {
    id: "purchase-shared",
    lines: [receiptLine("10.00", { quantity: dec("2") })],
  });
  await registerSeries(db, companyScope, {
    id: "series-shared",
    documentType: "sale-invoice",
    seriesCode: "S",
    numbering: "internal",
  });
  await registerNoteSeries(db, companyScope, {
    id: "note-series-shared",
    documentType: "sale-credit-note",
    seriesCode: "NC",
    numbering: "internal",
  });
  await createDraft(
    db,
    companyScope,
    invoiceDraft({
      id: "inv-shared",
      seriesId: "series-shared",
      sourceId: "sale-shared",
      quantity: dec("1"),
    }),
  );
  await issueInvoice(db, companyScope, "inv-shared", {
    idempotencyKey: `issue-${tag}`,
    paymentPlan: { dueDate: "2026-04-01" },
  });
  await issueCreditNote(
    db,
    companyScope,
    noteInput({
      id: "cn-shared",
      invoiceId: "inv-shared",
      seriesId: "note-series-shared",
      amount: money("1.00"),
      dueDate: "2026-04-15",
      idempotencyKey: `cn-${tag}`,
    }),
  );
  await db.unitOfWork.run(companyScope, () =>
    FulfillmentCommands.registerDelivery(fulfillmentContext(db, createFakeStock()), "sale-shared", {
      id: "del-shared",
      lines: [{ saleLineId: "l1", quantity: dec("1") }],
    }),
  );
  await confirmedStockSale(db, companyScope, stock, {
    id: "sale-return-shared",
    quantity: dec("2"),
  });
  await runWithStock(db, stock, companyScope, () =>
    FulfillmentCommands.registerDelivery(
      fulfillmentContext(db, stock),
      "sale-return-shared",
      deliveryInput({ id: "del-return-shared", quantity: dec("2") }),
    ),
  );
  await db.unitOfWork.run(companyScope, () =>
    FulfillmentCommands.registerReturn(
      returnContext(db, stock),
      returnInput({
        id: "ret-customer-shared",
        direction: "customer",
        saleId: "sale-return-shared",
        quantity: dec("1"),
      }),
    ),
  );
  await runWithReceiptStock(db, purchaseStock, companyScope, () =>
    FulfillmentCommands.registerGoodsReceipt(
      goodsReceiptContext(db, purchaseStock),
      "purchase-shared",
      receiptInput({ id: "gr-shared", quantity: dec("2") }),
    ),
  );
  await db.unitOfWork.run(companyScope, () =>
    FulfillmentCommands.registerReturn(
      returnContext(db, purchaseStock),
      returnInput({
        id: "ret-supplier-shared",
        direction: "supplier",
        purchaseId: "purchase-shared",
        quantity: dec("1"),
        destination: "supplier",
      }),
    ),
  );
  await setMapping(db, companyScope, {
    ledgerId: `ledger-${tag}`,
    journalId: `journal-${tag}`,
  });
  await setFiscalRequired(db, companyScope, "sale-invoice", tag === "a");
}

test("e2e RLS: every module isolates tenants, denies empty scope, rejects cross FKs and keeps role safe", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      await seedCompany(db, a, "a");
      await seedCompany(db, b, "b");
      await db.unitOfWork.run(b, async () => {
        await QuoteCommands.create(db.quoteWriter, quoteDto({ id: "quote-b-only" }));
        await db.outbox.enqueue({
          id: "msg-b-only",
          topic: "billing.contract-probe",
          aggregateId: "probe-b",
          idempotencyKey: "probe:b-only",
          payload: { payloadVersion: 1 },
        });
      });
      await confirmedSale(db, b, "sale-b-only", { quantity: dec("1") });
      await createDraft(
        db,
        b,
        invoiceDraft({ id: "inv-b-only", sourceId: "sale-b-only", quantity: dec("1") }),
      );
      await issueInvoice(db, b, "inv-b-only", {
        idempotencyKey: "issue-b-only",
        paymentPlan: { dueDate: "2026-04-01" },
      });
      await confirmedReceiptPurchase(db, b, {
        id: "purchase-b-only",
        lines: [receiptLine("10.00", { quantity: dec("1") })],
      });

      const tableRows = await admin.query(
        `select table_name from information_schema.tables
          where table_schema = 'billing' and table_name <> 'schema_migrations'
          order by table_name`,
      );
      const tables = tableRows.rows.map((row) => row.table_name);
      const readScoped = (companyScope) =>
        db.unitOfWork.run(companyScope, async () => {
          const snapshot = {};
          for (const table of tables) {
            const { rows } = await db.session.query(
              `select company_id, count(*)::int as count from billing.${table} group by company_id`,
            );
            snapshot[table] = rows;
          }
          return snapshot;
        });
      const rowsA = await readScoped(a);
      const rowsB = await readScoped(b);
      for (const table of tables) {
        assert.equal(rowsA[table].length, 1, `${table} has only tenant rows under A scope`);
        assert.equal(rowsA[table][0].company_id, "company-a", `${table} A scope owner`);
        assert.ok(rowsA[table][0].count > 0, `${table} seeded for A`);
        assert.equal(rowsB[table].length, 1, `${table} has only tenant rows under B scope`);
        assert.equal(rowsB[table][0].company_id, "company-b", `${table} B scope owner`);
        assert.ok(rowsB[table][0].count > 0, `${table} seeded for B`);
      }

      const probe = await app.connect();
      try {
        for (const table of tables) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        const denied = [
          `insert into billing.rounding_policies
             (company_id, document_type, rounding_mode, tax_timing)
           values ('company-a', 'sale', 'HALF_UP', 'per-line')`,
          `insert into billing.quotes
             (company_id, id, direction, status, revision, party_id, counterparty,
              currency_code, currency_scale, prices_include_taxes, rounding_mode,
              tax_timing, calculation)
           values ('company-a', 'no-scope', 'sale', 'draft', 1, 'p', '{}'::jsonb,
                   'UYU', 2, false, 'HALF_UP', 'per-line', '{}'::jsonb)`,
          `insert into billing.purchases
             (company_id, id, status, revision, party_id, counterparty, currency_code,
              currency_scale, prices_include_taxes, rounding_mode, tax_timing,
              cost_components, calculation, cost_breakdown)
           values ('company-a', 'no-scope', 'draft', 1, 'p', '{}'::jsonb,
                   'UYU', 2, false, 'HALF_UP', 'per-line', '[]'::jsonb, '{}'::jsonb,
                   '{}'::jsonb)`,
          `insert into billing.document_series
             (company_id, id, document_type, series_code, numbering, range_from, range_to,
              next_number, active)
           values ('company-a', 'no-scope', 'sale-invoice', 'Z', 'internal', 1, 10, 1, true)`,
          `insert into billing.payment_obligations
             (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
              amount_minor, due_date, kind, sequence)
           values ('company-a', 'inv-shared#9', 'inv-shared', 'receivable', 'party-1',
                   'UYU', 2, 100, '2026-04-01', 'invoice', 9)`,
          `insert into billing.deliveries (company_id, id, sale_id)
           values ('company-a', 'no-scope', 'sale-shared')`,
          `insert into billing.goods_receipts (company_id, id, purchase_id)
           values ('company-a', 'no-scope', 'purchase-shared')`,
          `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
           values ('company-a', 'no-scope', 'customer', 'sale-shared', 'r', 'actor')`,
          `insert into billing.accounting_mapping (company_id, ledger_id, journal_id)
           values ('company-a', 'ledger-x', 'journal-x')`,
          `insert into billing.fiscal_settings (company_id, document_kind, fiscal_required)
           values ('company-a', 'sale-invoice', false)`,
          `insert into billing.outbox_message
             (producer, id, company_id, topic, aggregate_id, payload, idempotency_key)
           values ('billing', 'no-scope', 'company-a', 'billing.probe', 'agg',
                   '{"payloadVersion":1}'::jsonb, 'probe:no-scope')`,
        ];
        for (const sql of denied) {
          await assert.rejects(
            probe.query(sql),
            (error) => error.code === "42501",
            sql.replace(/\s+/g, " "),
          );
        }
      } finally {
        probe.release();
      }

      const crossFk = [
        `insert into billing.quote_lines
           (company_id, quote_id, line_id, position, kind, quantity, line_data)
         values ('company-a', 'quote-b-only', 'cross-line', 0, 'service', 1, '{}'::jsonb)`,
        `insert into billing.sales
           (company_id, id, quote_id, status, revision, party_id, counterparty, currency_code,
            currency_scale, prices_include_taxes, rounding_mode, tax_timing, calculation)
         values ('company-a', 'cross-sale', 'quote-b-only', 'draft', 1, 'p', '{}'::jsonb,
                 'UYU', 2, false, 'HALF_UP', 'per-line', '{}'::jsonb)`,
        `insert into billing.deliveries (company_id, id, sale_id)
         values ('company-a', 'cross-delivery', 'sale-b-only')`,
        `insert into billing.goods_receipts (company_id, id, purchase_id)
         values ('company-a', 'cross-receipt', 'purchase-b-only')`,
        `insert into billing.payment_obligations
           (company_id, id, invoice_id, direction, party_id, currency_code, currency_scale,
            amount_minor, due_date, kind, sequence)
         values ('company-a', 'inv-b-only#9', 'inv-b-only', 'receivable', 'party-1',
                 'UYU', 2, 100, '2026-04-01', 'invoice', 9)`,
        `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
         values ('company-a', 'cross-return', 'customer', 'sale-b-only', 'r', 'actor')`,
        `insert into billing.notes
           (company_id, id, kind, direction, source_invoice_id, issued_at, accounting_date,
            party_id, counterparty, currency_code, currency_scale, prices_include_taxes,
            issuer_snapshot, reason, actor_id, net_minor, taxes_minor, total_minor)
         values ('company-a', 'note-cross-invoice', 'credit', 'sale', 'inv-b-only', now(),
                 current_date, 'party-1', '{}'::jsonb, 'UYU', 2, false, '{}'::jsonb, 'r',
                 'actor', 100, 0, 100)`,
        `insert into billing.posting_job_lines
           (company_id, fact_id, position, role, side, amount_minor)
         values ('company-a', 'sale-invoice:inv-b-only', 99, 'accounts-receivable', 'debit', 100)`,
        `insert into billing.outbox_delivery (company_id, producer, message_id, consumer)
         values ('company-a', 'billing', 'msg-b-only', 'host')`,
      ];
      for (const sql of crossFk) {
        await assert.rejects(
          () => db.unitOfWork.run(a, () => db.session.query(sql)),
          (error) => error.code === "23503",
          sql.replace(/\s+/g, " "),
        );
      }

      const role = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolsuper, false);
      assert.equal(role.rows[0].rolbypassrls, false);
      const owned = await admin.query(
        "select count(*)::int as count from pg_tables where schemaname = 'billing' and tableowner = $1",
        [appRole],
      );
      assert.equal(owned.rows[0].count, 0);
    },
    { appOptions: { max: 2 } },
  );
});
