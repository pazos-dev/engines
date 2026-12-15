import assert from "node:assert/strict";

import { SCHEMA_TABLES, dropSchema, migrateSchema } from "../dist/index.js";
import { integrationTest, withDatabase } from "./helpers/database.mjs";

async function tableNames(client) {
  const result = await client.query(
    `select table_name as name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'
      order by table_name`,
  );

  return result.rows.map((row) => row.name);
}

integrationTest(
  "dropSchema removes every table created by migrations v1..v9 and migrateSchema rebuilds cleanly",
  async () => {
    await withDatabase(async (client) => {
      const applied = await migrateSchema(client);

      assert.deepEqual([...applied], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      const before = await tableNames(client);

      assert.ok(before.includes("idempotency_key"));
      assert.ok(before.includes("schema_migration"));
      for (const table of SCHEMA_TABLES) {
        assert.ok(before.includes(table), `missing baseline table ${table}`);
      }

      await dropSchema(client);
      assert.deepEqual(await tableNames(client), [], "teardown leaves no table behind");

      const rebuilt = await migrateSchema(client);

      assert.deepEqual([...rebuilt], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
      assert.deepEqual(await tableNames(client), before);
    });
  },
);
