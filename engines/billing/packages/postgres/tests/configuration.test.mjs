import test from "node:test";
import assert from "node:assert/strict";

import { Decimal } from "@pazos-dev/money";
import { DomainError, RoundingPolicy, RoundingPolicySetting } from "@pazos-dev/billing-core";

import { withDatabase } from "./support/database.mjs";
import { SPLIT, V1_FROM, databaseFor, definition, scope } from "./support/configuration.mjs";

test("configuration: tax definitions version by validity and keep versions immutable", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");

    const v1 = definition({ id: "tax-iva-v1", version: 1, validFrom: V1_FROM, validUntil: SPLIT });
    const v2 = definition({
      id: "tax-iva-v2",
      version: 2,
      validFrom: SPLIT,
      validUntil: null,
      rate: Decimal.fromDecimal("0.22"),
    });
    const other = definition({
      id: "tax-other-v1",
      code: "IVA10",
      name: "IVA 10%",
      rate: Decimal.fromDecimal("0.10"),
      version: 1,
      validFrom: V1_FROM,
      validUntil: null,
      purchaseTreatment: "cost",
    });

    await db.unitOfWork.run(a, async () => {
      await db.taxDefinitions.register(other);
      await db.taxDefinitions.register(v1);
      await db.taxDefinitions.register(v2);

      const listed = await db.taxDefinitions.list();
      assert.deepEqual(
        listed.map((entry) => [entry.code, entry.version, entry.id]),
        [
          ["IVA10", 1, "tax-other-v1"],
          ["IVA21", 1, "tax-iva-v1"],
          ["IVA21", 2, "tax-iva-v2"],
        ],
      );
      assert.equal(listed[1].rate.toDecimal(), "0.21");
      assert.equal(listed[2].rate.toDecimal(), "0.22");
      assert.equal(listed[1].validUntil.toISOString(), SPLIT);
      assert.equal(listed[2].validUntil, null);
      assert.equal(listed[0].purchaseTreatment, "cost");

      const atStart = await db.taxDefinitions.findValidByCode("IVA21", new Date(V1_FROM));
      assert.equal(atStart.id, "tax-iva-v1");
      const beforeEnd = await db.taxDefinitions.findValidByCode(
        "IVA21",
        new Date("2026-06-30T23:59:59.999Z"),
      );
      assert.equal(beforeEnd.id, "tax-iva-v1");
      const atSplit = await db.taxDefinitions.findValidByCode("IVA21", new Date(SPLIT));
      assert.equal(atSplit.id, "tax-iva-v2");
      const beforeStart = await db.taxDefinitions.findValidByCode(
        "IVA21",
        new Date("2025-12-31T23:59:59.999Z"),
      );
      assert.equal(beforeStart, null);
      assert.equal(await db.taxDefinitions.findValidByCode("UNKNOWN", new Date(SPLIT)), null);

      const validMarch = await db.taxDefinitions.findValidAt(new Date("2026-03-01T00:00:00.000Z"));
      assert.deepEqual(
        validMarch.map((entry) => entry.id),
        ["tax-other-v1", "tax-iva-v1"],
      );
      const validAugust = await db.taxDefinitions.findValidAt(new Date("2026-08-01T00:00:00.000Z"));
      assert.deepEqual(
        validAugust.map((entry) => entry.id),
        ["tax-other-v1", "tax-iva-v2"],
      );
    });

    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.taxDefinitions.register(
            definition({ id: "tax-iva-v3", version: 3, validFrom: "2026-06-01T00:00:00.000Z" }),
          ),
        ),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "TaxValidityOverlapError");
        return true;
      },
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.taxDefinitions.register(
            definition({
              id: "tax-iva-v1-copy",
              version: 1,
              validFrom: "2025-01-01T00:00:00.000Z",
              validUntil: "2025-12-31T00:00:00.000Z",
            }),
          ),
        ),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "TaxDefinitionVersionExistsError");
        return true;
      },
    );
    await assert.rejects(
      () =>
        db.unitOfWork.run(a, () =>
          db.taxDefinitions.register(
            definition({
              id: "tax-iva-v1",
              code: "IVA99",
              version: 1,
              validFrom: "2028-01-01T00:00:00.000Z",
            }),
          ),
        ),
      (error) => {
        assert.ok(error instanceof DomainError);
        assert.equal(error.name, "TaxDefinitionIdExistsError");
        return true;
      },
    );

    await db.unitOfWork.run(a, async () => {
      const afterRejected = await db.taxDefinitions.list();
      assert.equal(afterRejected.length, 3);
      assert.equal(
        afterRejected.find((entry) => entry.id === "tax-iva-v1").rate.toDecimal(),
        "0.21",
      );
    });

    const persisted = await admin.query(
      "select count(*)::int as count from billing.tax_definitions where company_id = 'company-a'",
    );
    assert.equal(persisted.rows[0].count, 3);
  });
});

test("configuration: rounding policies upsert per document type and isolate companies", async () => {
  await withDatabase(async ({ admin, app }) => {
    const db = databaseFor(app);
    const a = scope("company-a");
    const b = scope("company-b");

    await db.unitOfWork.run(a, async () => {
      await db.roundingPolicies.set(
        new RoundingPolicySetting(
          "invoice",
          new RoundingPolicy({ mode: "HALF_EVEN", taxTiming: "per-tax" }),
        ),
      );
      await db.roundingPolicies.set(
        new RoundingPolicySetting(
          "sale",
          new RoundingPolicy({ mode: "DOWN", taxTiming: "per-line" }),
        ),
      );
      await db.roundingPolicies.set(
        new RoundingPolicySetting(
          "invoice",
          new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-line" }),
        ),
      );

      const invoice = await db.roundingPolicies.find("invoice");
      assert.equal(invoice.documentType, "invoice");
      assert.equal(invoice.policy.mode, "HALF_UP");
      assert.equal(invoice.policy.taxTiming, "per-line");
      assert.equal(await db.roundingPolicies.find("quote"), null);

      const listed = await db.roundingPolicies.list();
      assert.deepEqual(
        listed.map((entry) => [entry.documentType, entry.policy.mode, entry.policy.taxTiming]),
        [
          ["invoice", "HALF_UP", "per-line"],
          ["sale", "DOWN", "per-line"],
        ],
      );
    });

    await db.unitOfWork.run(b, async () => {
      assert.equal(await db.roundingPolicies.find("invoice"), null);
      await db.roundingPolicies.set(
        new RoundingPolicySetting(
          "invoice",
          new RoundingPolicy({ mode: "DOWN", taxTiming: "per-tax" }),
        ),
      );
    });

    await db.unitOfWork.run(a, async () => {
      const invoice = await db.roundingPolicies.find("invoice");
      assert.equal(invoice.policy.mode, "HALF_UP");
    });
    await db.unitOfWork.run(b, async () => {
      const invoice = await db.roundingPolicies.find("invoice");
      assert.equal(invoice.policy.mode, "DOWN");
    });

    const rows = await admin.query(
      `select company_id, document_type, rounding_mode, tax_timing
         from billing.rounding_policies order by company_id, document_type`,
    );
    assert.deepEqual(rows.rows, [
      {
        company_id: "company-a",
        document_type: "invoice",
        rounding_mode: "HALF_UP",
        tax_timing: "per-line",
      },
      {
        company_id: "company-a",
        document_type: "sale",
        rounding_mode: "DOWN",
        tax_timing: "per-line",
      },
      {
        company_id: "company-b",
        document_type: "invoice",
        rounding_mode: "DOWN",
        tax_timing: "per-tax",
      },
    ]);
  });
});
