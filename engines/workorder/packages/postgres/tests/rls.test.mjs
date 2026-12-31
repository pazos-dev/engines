import test from "node:test";
import assert from "node:assert/strict";
import {
  NoteCommands,
  NoteQueries,
  WorkOrderCommands,
  WorkOrderQueries,
} from "@pazos-dev/workorder-core";

import { BUSINESS_TABLES, appRole, withDatabase } from "./support/database.mjs";
import { customer, other, postgresEnvironment, scope } from "./support/environment.mjs";

async function seed(env, who) {
  const { intake } = await WorkOrderCommands.openIntake(env.unitOfWork, who, {
    idempotencyKey: "intake",
    customer,
  });
  const order = await env.open({ intakeId: intake.id }, who);
  await NoteCommands.addNote(env.unitOfWork, who, {
    idempotencyKey: "note",
    orderId: order.id,
    kind: "note",
    text: who.companyId,
  });
  return { intake, order };
}

test("a foreign id behaves as missing and companies do not share keys or numbers", async () => {
  await withDatabase(
    async ({ app }) => {
      const env = postgresEnvironment(app);
      const { order, intake } = await seed(env, scope);
      const own = await seed(env, other);
      assert.equal(own.order.number, 1000);

      assert.equal(await WorkOrderQueries.getOrder(env.unitOfWork, other, order.id), null);
      assert.equal(await WorkOrderQueries.history(env.unitOfWork, other, order.id), null);
      assert.equal(await WorkOrderQueries.intakeHistory(env.unitOfWork, other, intake.id), null);
      assert.equal(await NoteQueries.listNotes(env.unitOfWork, other, order.id), null);
      const page = await WorkOrderQueries.listOrders(env.unitOfWork, other, {}, { total: true });
      assert.deepEqual([page.total, page.items[0].id], [1, own.order.id]);
      await assert.rejects(env.run("addLine", order, { line: {} }, other), {
        name: "OrderNotFoundError",
      });
      // Con el pool de una sola conexion, A vuelve a ver solo lo suyo.
      const back = await WorkOrderQueries.listOrders(env.unitOfWork, scope);
      assert.deepEqual(
        back.items.map((entry) => entry.id),
        [order.id],
      );
    },
    { max: 1 },
  );
});

test("every table denies without scope, against a foreign company and after a rollback", async () => {
  await withDatabase(
    async ({ app, admin }) => {
      const env = postgresEnvironment(app);
      await seed(env, scope);
      const flags = await admin.query(
        `select c.relname as name, c.relrowsecurity and c.relforcerowsecurity as forced,
                pg_get_userbyid(c.relowner) = $1 as owned
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'workorder' and c.relkind = 'r' and c.relname <> 'schema_migrations'`,
        [appRole],
      );
      assert.deepEqual(
        flags.rows.map((row) => `workorder.${row.name}`).toSorted(),
        BUSINESS_TABLES.toSorted(),
      );
      assert.ok(flags.rows.every((row) => row.forced && !row.owned));
      const role = await admin.query(
        "select rolbypassrls, rolsuper from pg_roles where rolname = $1",
        [appRole],
      );
      assert.deepEqual(role.rows[0], { rolbypassrls: false, rolsuper: false });

      await assert.rejects(
        env.unitOfWork.run(other, async () => {
          throw new Error("rollback");
        }),
      );
      for (const table of BUSINESS_TABLES) {
        const { rows } = await app.query(`select count(*)::int as total from ${table}`);
        assert.equal(rows[0].total, 0, table);
      }
      await assert.rejects(
        app.query("insert into workorder.order_counters values ('c1', 1000)"),
        /row-level security/,
      );
      const client = await app.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('app.company_id', 'c2', true)");
        await assert.rejects(
          client.query("insert into workorder.order_counters values ('c1', 1000)"),
          /row-level security/,
        );
        await client.query("rollback");
        // Una fila de c2 no puede colgar de un padre de c1: la clave foranea es compuesta.
        await client.query("begin");
        await client.query("select set_config('app.company_id', 'c2', true)");
        await assert.rejects(
          client.query(
            `insert into workorder.notes (company_id, id, order_id, kind)
             select 'c2', 'x', 'id-2', 'note'`,
          ),
          /foreign key/,
        );
        await client.query("rollback");
      } finally {
        client.release();
      }
    },
    { max: 1 },
  );
});

test("history and notes are append-only and number and type are immutable", async () => {
  await withDatabase(async ({ app, admin }) => {
    const env = postgresEnvironment(app);
    await seed(env, scope);
    for (const statement of [
      "update workorder.history set actor_id = 'x'",
      "delete from workorder.history",
      "update workorder.note_versions set text = 'x'",
      "delete from workorder.note_versions",
      "delete from workorder.notes",
    ]) {
      await assert.rejects(admin.query(statement), /append-only/, statement);
    }
    await assert.rejects(admin.query("update workorder.orders set number = 2000"), /immutable/);
    await assert.rejects(admin.query("update workorder.orders set type = 'internal'"), /immutable/);
  });
});
