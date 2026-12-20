import test from "node:test";
import assert from "node:assert/strict";
import { adminUrl, appUrl, poolFor, prepareSchema } from "./support/database.mjs";

const ENTRY_INSERT = `insert into pricing.price_entries
  (company_id, id, list_id, sellable_id, amount_minor_units, currency_code, currency_scale,
   valid_from, valid_to, origin, supersedes_id)
  values ($1, $2, $3, $4, $5, 'UYU', 2, $6, $7, 'list', $8)`;

const OFFER_INSERT = `insert into pricing.offers
  (company_id, id, sellable_id, amount_minor_units, currency_code, currency_scale,
   valid_from, valid_to, supersedes_id)
  values ($1, $2, $3, $4, 'UYU', 2, $5, $6, $7)`;

async function withSchema(run) {
  const admin = poolFor(adminUrl);
  const app = poolFor(appUrl());
  try {
    await prepareSchema(admin);
    await run(app);
  } finally {
    await app.end();
    await admin.end();
  }
}

async function setContext(client, companyId) {
  await client.query("select set_config('app.company_id', $1, true)", [companyId]);
}

async function withCompany(app, companyId, work) {
  const client = await app.connect();
  try {
    await client.query("begin");
    await setContext(client, companyId);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function expectSqlError(client, sql, values, check) {
  await client.query("savepoint expected_error");
  try {
    await assert.rejects(client.query(sql, values), check);
  } finally {
    await client.query("rollback to savepoint expected_error");
  }
}

async function insertList(client, companyId, id) {
  await client.query(
    "insert into pricing.price_lists (company_id, id, name, active) values ($1, $2, $2, true)",
    [companyId, id],
  );
}

test("constraints: price entries reject overlaps and allow touching intervals", async () => {
  await withSchema(async (app) => {
    await withCompany(app, "company-a", async (client) => {
      await insertList(client, "company-a", "list-a");
      await client.query(ENTRY_INSERT, [
        "company-a",
        "entry-1",
        "list-a",
        "variant-1",
        "1000",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
      // [validFrom, validTo) semiabierto: tocar el borde no es solape.
      await client.query(ENTRY_INSERT, [
        "company-a",
        "entry-2",
        "list-a",
        "variant-1",
        "1200",
        new Date("2026-02-01T00:00:00.000Z"),
        new Date("2026-03-01T00:00:00.000Z"),
        null,
      ]);
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "entry-bad",
          "list-a",
          "variant-1",
          "1300",
          new Date("2026-01-15T00:00:00.000Z"),
          new Date("2026-01-20T00:00:00.000Z"),
          null,
        ],
        (error) => {
          assert.equal(error.code, "23P01");
          assert.equal(error.constraint, "price_entries_validity_exclusion");
          return true;
        },
      );
    });

    // La misma vigencia en otra empresa no colisiona.
    await withCompany(app, "company-b", async (client) => {
      await insertList(client, "company-b", "list-a");
      await client.query(ENTRY_INSERT, [
        "company-b",
        "entry-1",
        "list-a",
        "variant-1",
        "999",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
    });

    // Dos altas concurrentes solapadas: la exclusion deja ganar una sola.
    const left = await app.connect();
    const right = await app.connect();
    try {
      await left.query("begin");
      await setContext(left, "company-a");
      await left.query(ENTRY_INSERT, [
        "company-a",
        "entry-concurrent",
        "list-a",
        "variant-2",
        "1000",
        new Date("2026-04-01T00:00:00.000Z"),
        null,
        null,
      ]);

      await right.query("begin");
      await setContext(right, "company-a");
      const pending = right
        .query(ENTRY_INSERT, [
          "company-a",
          "entry-loser",
          "list-a",
          "variant-2",
          "1100",
          new Date("2026-04-15T00:00:00.000Z"),
          null,
          null,
        ])
        .then(
          () => null,
          (error) => error,
        );
      await left.query("commit");
      const error = await pending;
      assert.notEqual(error, null);
      assert.equal(error.code, "23P01");
      assert.equal(error.constraint, "price_entries_validity_exclusion");
      await right.query("rollback");
    } finally {
      left.release();
      right.release();
    }
  });
});

test("constraints: offer exclusion rejects overlaps and allows touching intervals", async () => {
  await withSchema(async (app) => {
    await withCompany(app, "company-a", async (client) => {
      await client.query(OFFER_INSERT, [
        "company-a",
        "offer-1",
        "variant-1",
        "800",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
      await client.query(OFFER_INSERT, [
        "company-a",
        "offer-2",
        "variant-1",
        "900",
        new Date("2026-02-01T00:00:00.000Z"),
        new Date("2026-03-01T00:00:00.000Z"),
        null,
      ]);
      await expectSqlError(
        client,
        OFFER_INSERT,
        [
          "company-a",
          "offer-bad",
          "variant-1",
          "700",
          new Date("2026-01-15T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23P01");
          assert.equal(error.constraint, "offers_validity_exclusion");
          return true;
        },
      );
    });

    const left = await app.connect();
    const right = await app.connect();
    try {
      await left.query("begin");
      await setContext(left, "company-a");
      await left.query(OFFER_INSERT, [
        "company-a",
        "offer-concurrent",
        "variant-2",
        "500",
        new Date("2026-04-01T00:00:00.000Z"),
        null,
        null,
      ]);

      await right.query("begin");
      await setContext(right, "company-a");
      const pending = right
        .query(OFFER_INSERT, [
          "company-a",
          "offer-loser",
          "variant-2",
          "600",
          new Date("2026-04-15T00:00:00.000Z"),
          null,
          null,
        ])
        .then(
          () => null,
          (error) => error,
        );
      await left.query("commit");
      const error = await pending;
      assert.notEqual(error, null);
      assert.equal(error.code, "23P01");
      assert.equal(error.constraint, "offers_validity_exclusion");
      await right.query("rollback");
    } finally {
      left.release();
      right.release();
    }
  });
});

test("constraints: composite foreign keys reject references across companies", async () => {
  await withSchema(async (app) => {
    await withCompany(app, "company-b", async (client) => {
      await insertList(client, "company-b", "list-b");
      await client.query(ENTRY_INSERT, [
        "company-b",
        "entry-b",
        "list-b",
        "variant-1",
        "1000",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
      await client.query(OFFER_INSERT, [
        "company-b",
        "offer-b",
        "variant-1",
        "800",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
    });

    await withCompany(app, "company-a", async (client) => {
      await insertList(client, "company-a", "list-a");

      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "entry-cross-list",
          "list-b",
          "variant-1",
          "1000",
          new Date("2026-03-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "price_entries_list_fk");
          return true;
        },
      );

      await client.query(ENTRY_INSERT, [
        "company-a",
        "entry-a",
        "list-a",
        "variant-1",
        "1000",
        new Date("2026-01-01T00:00:00.000Z"),
        new Date("2026-02-01T00:00:00.000Z"),
        null,
      ]);
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "entry-cross-supersedes",
          "list-a",
          "variant-1",
          "1100",
          new Date("2026-02-01T00:00:00.000Z"),
          null,
          "entry-b",
        ],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "price_entries_supersedes_fk");
          return true;
        },
      );

      await expectSqlError(
        client,
        OFFER_INSERT,
        [
          "company-a",
          "offer-cross-supersedes",
          "variant-1",
          "900",
          new Date("2026-02-01T00:00:00.000Z"),
          null,
          "offer-b",
        ],
        (error) => {
          assert.equal(error.code, "23503");
          assert.equal(error.constraint, "offers_supersedes_fk");
          return true;
        },
      );
    });
  });
});

test("constraints: amount and validity checks reject invalid rows at the database", async () => {
  await withSchema(async (app) => {
    await withCompany(app, "company-a", async (client) => {
      await insertList(client, "company-a", "list-a");
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "negative",
          "list-a",
          "variant-1",
          "-1",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "price_entries_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "fractional",
          "list-a",
          "variant-1",
          "10.5",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "price_entries_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "scaled-integral",
          "list-a",
          "variant-1",
          "10.0",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "price_entries_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        OFFER_INSERT,
        [
          "company-a",
          "offer-negative",
          "variant-1",
          "-1",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "offers_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        OFFER_INSERT,
        [
          "company-a",
          "offer-fractional",
          "variant-1",
          "10.5",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "offers_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        OFFER_INSERT,
        [
          "company-a",
          "offer-scaled-integral",
          "variant-1",
          "10.0",
          new Date("2026-01-01T00:00:00.000Z"),
          null,
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "offers_amount_non_negative");
          return true;
        },
      );
      await expectSqlError(
        client,
        ENTRY_INSERT,
        [
          "company-a",
          "bad-window",
          "list-a",
          "variant-1",
          "1000",
          new Date("2026-02-01T00:00:00.000Z"),
          new Date("2026-02-01T00:00:00.000Z"),
          null,
        ],
        (error) => {
          assert.equal(error.code, "23514");
          assert.equal(error.constraint, "price_entries_validity_window");
          return true;
        },
      );
    });
  });
});
