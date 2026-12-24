import test from "node:test";
import assert from "node:assert/strict";

import {
  DocumentSeriesCommands,
  DocumentSeriesError,
  DocumentSeriesQueries,
} from "@pazos-dev/billing-core";

import { databaseFor, scope } from "./support/configuration.mjs";
import { withDatabase } from "./support/database.mjs";
import { registerSeries } from "./support/invoicing.mjs";

test("series postgres: concurrent internal numbering has no duplicates or gaps and rejects exhaustion", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await registerSeries(db, a, {
      id: "series-concurrent",
      seriesCode: "A",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo: 5,
    });
    await registerSeries(db, a, {
      id: "series-external",
      seriesCode: "E",
      numbering: "external",
      rangeFrom: 10,
      rangeTo: 20,
    });

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        db.unitOfWork.run(a, () =>
          DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-concurrent"),
        ),
      ),
    );
    const fulfilled = results.filter((entry) => entry.status === "fulfilled");
    const rejected = results.filter((entry) => entry.status === "rejected");
    assert.equal(fulfilled.length, 5);
    assert.equal(rejected.length, 3);
    assert.deepEqual(
      fulfilled.map((entry) => entry.value).toSorted((left, right) => left - right),
      [1, 2, 3, 4, 5],
    );
    for (const failure of rejected) {
      assert.ok(failure.reason instanceof DocumentSeriesError);
      assert.equal(failure.reason.name, "DocumentSeriesExhaustedError");
    }
    const stored = await db.unitOfWork.run(a, () =>
      DocumentSeriesQueries.get(db.documentSeriesReader, "series-concurrent"),
    );
    assert.equal(stored.id, "series-concurrent");
    const counter = await admin.query(
      "select next_number from billing.document_series where id = 'series-concurrent'",
    );
    assert.equal(counter.rows[0].next_number, 6);

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-external"),
        ),
      (error) =>
        error instanceof DocumentSeriesError &&
        error.name === "ExternalDocumentSeriesNumberingError",
    );
    const externalCounter = await admin.query(
      "select next_number from billing.document_series where id = 'series-external'",
    );
    assert.equal(externalCounter.rows[0].next_number, null);
  });
});

test("series postgres: rollback does not consume a number and inactive series are rejected", async () => {
  await withDatabase(async ({ app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    await registerSeries(db, a, {
      id: "series-rollback",
      seriesCode: "R",
      rangeFrom: 10,
      rangeTo: 11,
    });

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, async () => {
          const assigned = await DocumentSeriesCommands.assignNextNumber(
            db.documentSeriesNumbering,
            "series-rollback",
          );
          assert.equal(assigned, 10);
          throw new Error("rollback numbering");
        }),
      /rollback numbering/,
    );
    const first = await db.unitOfWork.run(a, () =>
      DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-rollback"),
    );
    assert.equal(first, 10);
    const second = await db.unitOfWork.run(a, () =>
      DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-rollback"),
    );
    assert.equal(second, 11);
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-rollback"),
        ),
      (error) =>
        error instanceof DocumentSeriesError && error.name === "DocumentSeriesExhaustedError",
    );

    await db.unitOfWork.run(a, () =>
      DocumentSeriesCommands.setActive(db.documentSeriesReader, db.documentSeriesWriter, {
        seriesId: "series-rollback",
        active: false,
      }),
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          DocumentSeriesCommands.assignNextNumber(db.documentSeriesNumbering, "series-rollback"),
        ),
      (error) =>
        error instanceof DocumentSeriesError && error.name === "DocumentSeriesInactiveError",
    );
  });
});
