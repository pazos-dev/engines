import test from "node:test";
import assert from "node:assert/strict";

import { Decimal, money } from "@pazos-dev/money";

import {
  BillingPostgresError,
  decodeDecimal,
  decodeMinorUnits,
  encodeDecimal,
  encodeMinorUnits,
} from "../dist/index.js";
import { withDatabase } from "./support/database.mjs";

const UYU = money.Currency.create("UYU", 2);
const MAX_BIGINT = 9_223_372_036_854_775_807n;
const MIN_BIGINT = -9_223_372_036_854_775_808n;

test("values: Money minor units round-trip through a real BIGINT without losing bigint range", async () => {
  await withDatabase(async ({ admin }) => {
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query(
        "create temporary table billing_value_probe (minor_units bigint not null, rate numeric not null) on commit drop",
      );

      for (const value of [0n, 1n, -1n, MAX_BIGINT, MIN_BIGINT]) {
        const asMoney = money.Money.fromMinorUnits(value, UYU);
        await client.query(
          "insert into billing_value_probe (minor_units, rate) values ($1::bigint, $2::numeric)",
          [encodeMinorUnits(asMoney.minorUnits), encodeDecimal(Decimal.fromDecimal("0"))],
        );
        const { rows } = await client.query(
          "select minor_units, rate from billing_value_probe order by minor_units desc limit 1",
        );
        assert.equal(typeof rows[0].minor_units, "string");
        assert.equal(decodeMinorUnits(rows[0].minor_units), value);
        await client.query("delete from billing_value_probe");
      }
      await client.query("commit");
    } finally {
      client.release();
    }

    for (const overflow of [MAX_BIGINT + 1n, MIN_BIGINT - 1n]) {
      assert.throws(
        () => encodeMinorUnits(overflow),
        (error) => {
          assert.ok(error instanceof BillingPostgresError);
          assert.equal(error.name, "StoredValueOutOfRangeError");
          return true;
        },
      );
    }
    for (const invalid of [1, "10", null]) {
      assert.throws(
        () => encodeMinorUnits(invalid),
        (error) =>
          error instanceof BillingPostgresError && error.name === "InvalidStoredValueError",
      );
    }
    for (const invalid of [12, "12.5", " 12", "", null]) {
      assert.throws(
        () => decodeMinorUnits(invalid),
        (error) => error instanceof BillingPostgresError,
        JSON.stringify(invalid),
      );
    }
    assert.throws(
      () => decodeMinorUnits((MAX_BIGINT + 1n).toString()),
      (error) => error.name === "StoredValueOutOfRangeError",
    );
    assert.equal(decodeMinorUnits(MAX_BIGINT.toString()), MAX_BIGINT);
  });
});

test("values: Decimal round-trips exactly through NUMERIC with scale 0..12 and rejects truncation", async () => {
  await withDatabase(async ({ admin }) => {
    const texts = [
      "0",
      "0.000000000001",
      "-123.123456789012",
      "123456789012345678901234567890.123456789012",
    ];
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query(
        "create temporary table billing_decimal_probe (rate numeric not null) on commit drop",
      );
      for (const text of texts) {
        const decimal = Decimal.fromDecimal(text);
        await client.query("insert into billing_decimal_probe (rate) values ($1::numeric)", [
          encodeDecimal(decimal),
        ]);
        const { rows } = await client.query("select rate from billing_decimal_probe");
        assert.equal(typeof rows[0].rate, "string");
        const decoded = decodeDecimal(rows[0].rate);
        assert.equal(decoded.toDecimal(), decimal.toDecimal());
        await client.query("delete from billing_decimal_probe");
      }
      await client.query("commit");
    } finally {
      client.release();
    }

    assert.throws(
      () => encodeDecimal("0.10"),
      (error) => error instanceof BillingPostgresError && error.name === "InvalidStoredValueError",
    );
    for (const invalid of ["0.0000000000001", "1e-2", 12.5, null]) {
      assert.throws(
        () => decodeDecimal(invalid),
        (error) =>
          error instanceof BillingPostgresError && error.name === "InvalidStoredValueError",
        JSON.stringify(invalid),
      );
    }
  });
});
