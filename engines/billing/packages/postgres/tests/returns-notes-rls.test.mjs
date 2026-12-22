import test from "node:test";
import assert from "node:assert/strict";

import { FulfillmentQueries, NoteQueries } from "@pazos-dev/billing-core";

import { appRole, withDatabase } from "./support/database.mjs";
import { databaseFor, scope } from "./support/configuration.mjs";
import {
  issueCreditNote,
  issuedSaleInvoice,
  noteInput,
  registerNoteSeries,
} from "./support/notes.mjs";
import { money } from "./support/sales.mjs";

const NEW_TABLES = [
  "returns",
  "return_lines",
  "sale_line_return_totals",
  "purchase_line_return_totals",
  "notes",
  "note_lines",
  "invoice_line_credit_totals",
];

test("returns and notes RLS: isolate tenants, deny empty scope and reject cross-tenant references", async () => {
  await withDatabase(
    async ({ admin, app }) => {
      const db = databaseFor(app);
      const a = scope("company-a");
      const b = scope("company-b");
      await issuedSaleInvoice(db, a, { invoiceId: "inv-1", saleId: "sale-1" });
      await issuedSaleInvoice(db, b, {
        invoiceId: "inv-1",
        saleId: "sale-1",
        issueKey: "b-issue-1",
      });
      await issuedSaleInvoice(db, b, {
        invoiceId: "inv-b-only",
        saleId: "sale-b-only",
        issueKey: "b-issue-2",
      });
      for (const [target, code] of [
        [a, "NC"],
        [b, "NB"],
      ]) {
        await registerNoteSeries(db, target, {
          id: "series-1",
          documentType: "sale-credit-note",
          seriesCode: code,
          numbering: "internal",
        });
      }
      await issueCreditNote(
        db,
        a,
        noteInput({
          id: "note-shared",
          invoiceId: "inv-1",
          seriesId: "series-1",
          reason: "a-reason",
          amount: money("5.00"),
          idempotencyKey: "a-note-1",
        }),
      );
      await issueCreditNote(
        db,
        b,
        noteInput({
          id: "note-shared",
          invoiceId: "inv-1",
          seriesId: "series-1",
          reason: "b-reason",
          amount: money("2.00"),
          idempotencyKey: "b-note-1",
        }),
      );
      await issueCreditNote(
        db,
        b,
        noteInput({
          id: "note-b-only",
          invoiceId: "inv-b-only",
          seriesId: "series-1",
          reason: "b-only",
          amount: money("1.00"),
          idempotencyKey: "b-note-2",
        }),
      );

      await db.unitOfWork.run(a, async () => {
        await db.session.query(
          `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
           values ('company-a', 'ret-shared', 'customer', 'sale-1', 'a-return', 'actor')`,
        );
        await db.session.query(
          `insert into billing.return_lines
             (company_id, return_id, direction, sale_id, source_line_id, position,
              quantity, warehouse_id, destination)
           values ('company-a', 'ret-shared', 'customer', 'sale-1', 'l1', 0, 1, 'wh-1',
                   'quarantine')`,
        );
        await db.session.query(
          `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
           values ('company-a', 'ret-a-only', 'customer', 'sale-1', 'a-only', 'actor')`,
        );
        await db.session.query(
          `insert into billing.return_lines
             (company_id, return_id, direction, sale_id, source_line_id, position,
              quantity, warehouse_id, destination)
           values ('company-a', 'ret-a-only', 'customer', 'sale-1', 'l1', 0, 1, 'wh-1',
                   'quarantine')`,
        );
      });
      await db.unitOfWork.run(b, async () => {
        await db.session.query(
          `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
           values ('company-b', 'ret-shared', 'customer', 'sale-1', 'b-return', 'actor')`,
        );
        await db.session.query(
          `insert into billing.return_lines
             (company_id, return_id, direction, sale_id, source_line_id, position,
              quantity, warehouse_id, destination)
           values ('company-b', 'ret-shared', 'customer', 'sale-1', 'l1', 0, 1, 'wh-1',
                   'quarantine')`,
        );
      });

      const notesA = await db.unitOfWork.run(a, () =>
        NoteQueries.list(db.noteReader, { limit: 10 }),
      );
      assert.deepEqual(
        notesA.items.map((entry) => entry.id),
        ["note-shared"],
      );
      assert.equal(notesA.items[0].reason, "a-reason");
      const notesB = await db.unitOfWork.run(b, () =>
        NoteQueries.list(db.noteReader, { limit: 10 }),
      );
      assert.deepEqual(
        notesB.items.map((entry) => entry.id),
        ["note-b-only", "note-shared"],
      );
      assert.equal(
        await db.unitOfWork.run(a, () => NoteQueries.get(db.noteReader, "note-b-only")),
        null,
      );
      const returnsA = await db.unitOfWork.run(a, () =>
        FulfillmentQueries.listReturns(db.returnReader, { limit: 10 }),
      );
      assert.deepEqual(
        returnsA.items.map((entry) => entry.id),
        ["ret-a-only", "ret-shared"],
      );
      assert.equal(returnsA.items[1].reason, "a-return");
      const returnsB = await db.unitOfWork.run(b, () =>
        FulfillmentQueries.listReturns(db.returnReader, { limit: 10 }),
      );
      assert.deepEqual(
        returnsB.items.map((entry) => entry.id),
        ["ret-shared"],
      );
      assert.equal(returnsB.items[0].reason, "b-return");
      assert.equal(
        await db.unitOfWork
          .run(a, () => db.returnReader.findById("ret-a-only"))
          .then((entry) => entry.id),
        "ret-a-only",
      );

      const probe = await app.connect();
      try {
        for (const table of NEW_TABLES) {
          const counted = await probe.query(`select count(*)::int as count from billing.${table}`);
          assert.equal(counted.rows[0].count, 0, `${table} without context`);
        }
        await assert.rejects(
          probe.query(
            `insert into billing.notes
               (company_id, id, kind, direction, source_invoice_id, issued_at, accounting_date,
                party_id, counterparty, currency_code, currency_scale, prices_include_taxes,
                issuer_snapshot, reason, actor_id, net_minor, taxes_minor, total_minor)
             values ('company-a', 'note-no-scope', 'credit', 'sale', 'inv-1', now(), current_date,
                     'party-1', '{}'::jsonb, 'UYU', 2, false, '{}'::jsonb, 'r', 'actor', 100, 0, 100)`,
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
              `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
               values ('company-b', 'ret-foreign', 'customer', 'sale-1', 'r', 'actor')`,
            ),
          ),
        (error) => error.code === "42501",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.returns (company_id, id, direction, sale_id, reason, actor_id)
               values ('company-a', 'ret-cross-sale', 'customer', 'sale-b-only', 'r', 'actor')`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              `insert into billing.notes
                 (company_id, id, kind, direction, source_invoice_id, issued_at, accounting_date,
                  party_id, counterparty, currency_code, currency_scale, prices_include_taxes,
                  issuer_snapshot, reason, actor_id, net_minor, taxes_minor, total_minor)
               values ('company-a', 'note-cross-invoice', 'credit', 'sale', 'inv-b-only', now(),
                       current_date, 'party-1', '{}'::jsonb, 'UYU', 2, false, '{}'::jsonb, 'r',
                       'actor', 100, 0, 100)`,
            ),
          ),
        (error) => error.code === "23503",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              "delete from billing.notes where company_id = 'company-a' and id = 'note-shared'",
            ),
          ),
        (error) => error.code === "23514",
      );
      await assert.rejects(
        () =>
          db.unitOfWork.run(a, () =>
            db.session.query(
              "update billing.returns set reason = 'changed' where company_id = 'company-a' and id = 'ret-shared'",
            ),
          ),
        (error) => error.code === "23514",
      );

      const role = await admin.query(
        "select rolsuper, rolbypassrls from pg_roles where rolname = $1",
        [appRole],
      );
      assert.equal(role.rows[0].rolsuper, false);
      assert.equal(role.rows[0].rolbypassrls, false);
      for (const table of NEW_TABLES) {
        const owner = await admin.query(
          "select tableowner from pg_tables where schemaname = 'billing' and tablename = $1",
          [table],
        );
        assert.notEqual(owner.rows[0].tableowner, appRole);
      }
    },
    { appOptions: { max: 4 } },
  );
});
