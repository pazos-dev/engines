import test from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "@pazos-dev/money";
import {
  ArticleId,
  ClosedPeriodId,
  CompanyScope,
  CostAdjustmentId,
  CostEntryId,
  CostLayerId,
  CostMethodConfigId,
  CostOfSaleRecordId,
  DomainError,
  Quantity,
  SourceReference,
  UnitCost,
  WarehouseId,
} from "../../../dist/index.js";

test("opaque identifiers accept non-empty strings and compare by value", () => {
  const ids = [
    ArticleId.from("article-1"),
    WarehouseId.from("warehouse-1"),
    CostEntryId.from("entry-1"),
    CostLayerId.from("layer-1"),
    CostAdjustmentId.from("adjustment-1"),
    CostOfSaleRecordId.from("sale-1"),
    CostMethodConfigId.from("config-1"),
    ClosedPeriodId.from("period-1"),
  ];
  assert.equal(ids.length, 8);
  assert.equal(ArticleId.from("article-1").equals(ids[0]), true);
  assert.equal(ArticleId.from("article-2").equals(ids[0]), false);
  assert.equal(Object.isFrozen(ids[0]), true);
  assert.throws(
    () => ArticleId.from(" "),
    (error) => error instanceof DomainError && error.name === "InvalidArticleIdError",
  );
});

test("CompanyScope keeps opaque company and optional actor identities", () => {
  const scope = new CompanyScope("company-1", "actor-1");
  assert.equal(scope.companyId, "company-1");
  assert.equal(scope.actorId, "actor-1");
  assert.equal(scope.equals(new CompanyScope("company-1", "actor-1")), true);
  assert.equal(scope.equals(new CompanyScope("company-1")), false);
  assert.deepEqual(scope.toJSON(), { companyId: "company-1", actorId: "actor-1" });
  assert.throws(
    () => new CompanyScope(" "),
    (error) => error instanceof DomainError && error.name === "InvalidCompanyIdError",
  );
  assert.throws(
    () => new CompanyScope("company-1", " "),
    (error) => error instanceof DomainError && error.name === "InvalidActorIdError",
  );
});

test("Quantity is a strictly positive exact decimal", () => {
  const quantity = Quantity.fromDecimal("2.500");
  assert.equal(quantity.toDecimal(), "2.500");
  assert.equal(quantity.equals(Quantity.fromDecimal("2.5")), true);
  assert.equal(quantity.compare(Quantity.fromDecimal("2.5")), 0);
  assert.equal(quantity.compare(Quantity.fromDecimal("3")), -1);
  assert.equal(quantity.toJSON(), "2.500");
  assert.equal(Object.isFrozen(quantity), true);
  assert.throws(
    () => Quantity.fromDecimal("0"),
    (error) => error instanceof DomainError && error.name === "NonPositiveQuantityError",
  );
  assert.throws(
    () => Quantity.fromDecimal("-1"),
    (error) => error instanceof DomainError && error.name === "NonPositiveQuantityError",
  );
  assert.throws(
    () => Quantity.fromDecimal("abc"),
    (error) => error instanceof DomainError && error.name === "InvalidQuantityError",
  );
  assert.throws(
    () => Quantity.fromValue(Decimal.fromDecimal("0")),
    (error) => error instanceof DomainError && error.name === "NonPositiveQuantityError",
  );
});

test("UnitCost accepts non-negative exact decimals and rejects negatives", () => {
  const unitCost = UnitCost.fromDecimal("125.50");
  assert.equal(unitCost.toDecimal(), "125.50");
  assert.equal(unitCost.equals(UnitCost.fromDecimal("125.5")), true);
  assert.equal(unitCost.compare(UnitCost.fromDecimal("125")), 1);
  assert.equal(UnitCost.fromDecimal("0").toDecimal(), "0");
  assert.equal(Object.isFrozen(unitCost), true);
  assert.throws(
    () => UnitCost.fromDecimal("-0.01"),
    (error) => error instanceof DomainError && error.name === "NegativeUnitCostError",
  );
  assert.throws(
    () => UnitCost.fromDecimal("bad"),
    (error) => error instanceof DomainError && error.name === "InvalidUnitCostError",
  );
});

test("SourceReference validates kind and opaque reference id", () => {
  const reference = SourceReference.create({ kind: "movement", referenceId: "move-1" });
  assert.equal(reference.kind, "movement");
  assert.equal(reference.referenceId, "move-1");
  assert.equal(
    reference.equals(SourceReference.create({ kind: "movement", referenceId: "move-1" })),
    true,
  );
  assert.equal(
    reference.equals(SourceReference.create({ kind: "manual", referenceId: "move-1" })),
    false,
  );
  assert.deepEqual(reference.toJSON(), { kind: "movement", referenceId: "move-1" });
  assert.equal(Object.isFrozen(reference), true);
  assert.throws(
    () => SourceReference.create({ kind: "unknown", referenceId: "doc-1" }),
    (error) => error instanceof DomainError && error.name === "InvalidSourceReferenceKindError",
  );
  assert.throws(
    () => SourceReference.create({ kind: "purchase", referenceId: " " }),
    (error) => error instanceof DomainError && error.name === "InvalidSourceReferenceIdError",
  );
});
