import test from "node:test";
import assert from "node:assert/strict";

import { InvoiceError, ObligationError, PaymentObligation, PaymentPlan } from "../../dist/index.js";
import { USD, amount } from "../support/fixtures.mjs";
import { allocatedLine, invoiceOf, sourceLineSnapshot } from "../support/invoice-fixtures.mjs";

function assertDomainError(error, expectedName, ExpectedClass) {
  assert.ok(error instanceof ExpectedClass, `${expectedName}: wrong class ${error?.name}`);
  assert.equal(error.name, expectedName);
  return true;
}

function saleSource() {
  return { invoiceId: "inv-1", direction: "sale", partyId: "party-1" };
}

test("payment obligations: single due date creates one immutable receivable for the total", () => {
  const total = amount("120.00");
  const obligations = PaymentPlan.obligations(saleSource(), total, { dueDate: "2026-04-01" });
  assert.equal(obligations.length, 1);
  const [obligation] = obligations;
  assert.ok(obligation instanceof PaymentObligation);
  assert.equal(obligation.id, "inv-1#1");
  assert.equal(obligation.invoiceId, "inv-1");
  assert.equal(obligation.direction, "receivable");
  assert.equal(obligation.partyId, "party-1");
  assert.equal(obligation.currency.code, "UYU");
  assert.equal(obligation.amount.toDecimal(), "120.00");
  assert.equal(obligation.dueDate, "2026-04-01");
  assert.equal(obligation.kind, "invoice");
  assert.equal(obligation.sequence, 1);
  assert.equal(Object.isFrozen(obligation), true);
  assert.throws(() => {
    obligation.amount = amount("1.00");
  }, TypeError);
});

test("payment obligations: purchase plans are payable and omitted amounts split exactly", () => {
  const total = amount("10.00");
  const obligations = PaymentPlan.obligations(
    { invoiceId: "inv-p", direction: "purchase", partyId: "supplier-1" },
    total,
    {
      installments: [
        { dueDate: "2026-04-01" },
        { dueDate: "2026-05-01" },
        { dueDate: "2026-06-01" },
      ],
    },
  );
  assert.deepEqual(
    obligations.map((entry) => [entry.id, entry.direction, entry.amount.toDecimal()]),
    [
      ["inv-p#1", "payable", "3.34"],
      ["inv-p#2", "payable", "3.33"],
      ["inv-p#3", "payable", "3.33"],
    ],
  );
  assert.deepEqual(
    obligations.map((entry) => entry.sequence),
    [1, 2, 3],
  );
  const summed = obligations.reduce((sum, entry) => sum + entry.amount.minorUnits, 0n);
  assert.equal(summed, total.minorUnits);
});

test("payment obligations: explicit amounts must sum exactly and mixed plans allocate the rest", () => {
  const total = amount("100.00");
  const explicit = PaymentPlan.obligations(saleSource(), total, {
    installments: [
      { dueDate: "2026-04-01", amount: amount("40.00") },
      { dueDate: "2026-05-01", amount: amount("60.00") },
    ],
  });
  assert.deepEqual(
    explicit.map((entry) => entry.amount.toDecimal()),
    ["40.00", "60.00"],
  );
  const mixed = PaymentPlan.obligations(saleSource(), total, {
    installments: [
      { dueDate: "2026-04-01", amount: amount("20.00") },
      { dueDate: "2026-05-01" },
      { dueDate: "2026-06-01" },
    ],
  });
  assert.deepEqual(
    mixed.map((entry) => entry.amount.toDecimal()),
    ["20.00", "40.00", "40.00"],
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), total, {
        installments: [
          { dueDate: "2026-04-01", amount: amount("40.00") },
          { dueDate: "2026-05-01", amount: amount("59.99") },
        ],
      }),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), amount("0.02"), {
        installments: [
          { dueDate: "2026-04-01" },
          { dueDate: "2026-05-01" },
          { dueDate: "2026-06-01" },
        ],
      }),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );
});

test("payment obligations: invalid plans, due dates, amounts and directions are rejected", () => {
  const total = amount("100.00");
  assert.throws(
    () => PaymentPlan.obligations(saleSource(), total, { installments: [] }),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );
  assert.throws(
    () => PaymentPlan.obligations(saleSource(), total, { dueDate: "2026-02-30" }),
    (error) => assertDomainError(error, "InvalidObligationDueDateError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), total, {
        installments: [{ dueDate: "04/01/2026" }],
      }),
    (error) => assertDomainError(error, "InvalidObligationDueDateError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), total, {
        dueDate: "2026-04-01",
        installments: [{ dueDate: "2026-04-01" }],
      }),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), total, {
        installments: [{ dueDate: "2026-04-01", amount: amount("0.00") }],
      }),
    (error) => assertDomainError(error, "InvalidObligationAmountError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(saleSource(), total, {
        installments: [{ dueDate: "2026-04-01", amount: amount("100.00", USD) }],
      }),
    (error) => assertDomainError(error, "InvalidObligationAmountError", ObligationError),
  );
  assert.throws(
    () =>
      PaymentPlan.obligations(
        { invoiceId: "inv-1", direction: "other", partyId: "party-1" },
        total,
        { dueDate: "2026-04-01" },
      ),
    (error) => assertDomainError(error, "InvalidPaymentPlanError", ObligationError),
  );
});

test("payment obligations: entity rejects mismatched deterministic ids and non-positive amounts", () => {
  assert.throws(
    () =>
      new PaymentObligation({
        id: "inv-1#9",
        invoiceId: "inv-1",
        direction: "receivable",
        partyId: "party-1",
        amount: amount("1.00"),
        dueDate: "2026-04-01",
        sequence: 1,
      }),
    (error) => assertDomainError(error, "InvalidObligationIdError", ObligationError),
  );
  assert.throws(
    () =>
      new PaymentObligation({
        id: "inv-1#1",
        invoiceId: "inv-1",
        direction: "receivable",
        partyId: "party-1",
        amount: amount("-1.00"),
        dueDate: "2026-04-01",
        sequence: 1,
      }),
    (error) => assertDomainError(error, "InvalidObligationAmountError", ObligationError),
  );
  assert.throws(
    () =>
      new PaymentObligation({
        id: "inv-1#0",
        invoiceId: "inv-1",
        direction: "receivable",
        partyId: "party-1",
        amount: amount("1.00"),
        dueDate: "2026-04-01",
        sequence: 0,
      }),
    (error) => assertDomainError(error, "InvalidObligationSequenceError", ObligationError),
  );
});

test("invoice issuance: draft freezes number, issuedAt and accountingDate and cannot be edited", () => {
  const line = allocatedLine("il-1", [{ source: sourceLineSnapshot() }]);
  const draft = invoiceOf({
    id: "inv-issue",
    lines: [line],
    seriesId: "series-1",
  });
  const issuedAt = new Date("2026-03-15T23:30:00.000Z");
  const issued = draft.issue({
    number: 7,
    issuedAt,
    accountingDate: "2026-03-15",
  });
  assert.equal(issued.status, "issued");
  assert.equal(issued.number, 7);
  assert.equal(issued.issuedAt.toISOString(), issuedAt.toISOString());
  assert.notEqual(issued.issuedAt, issuedAt);
  issuedAt.setTime(0);
  assert.equal(issued.issuedAt.toISOString(), "2026-03-15T23:30:00.000Z");
  const frozenIssuedAt = new Date("2026-03-15T23:30:00.000Z");
  assert.equal(issued.accountingDate, "2026-03-15");
  assert.equal(issued.totals.total.toDecimal(), draft.totals.total.toDecimal());
  assert.equal(Object.isFrozen(issued), true);

  assert.throws(
    () =>
      issued.update(issued.revision, {
        counterparty: issued.counterparty,
        currency: issued.currency,
        pricesIncludeTaxes: issued.pricesIncludeTaxes,
        issuerSnapshot: issued.issuerSnapshot,
        seriesId: issued.seriesId,
        supplierVoucher: issued.supplierVoucher,
        lines: issued.lines,
      }),
    (error) => assertDomainError(error, "InvoiceAlreadyIssuedError", InvoiceError),
  );
  assert.throws(
    () => issued.issue({ number: 8, issuedAt: frozenIssuedAt, accountingDate: "2026-03-15" }),
    (error) => assertDomainError(error, "InvoiceAlreadyIssuedError", InvoiceError),
  );

  const external = draft.issue({
    number: null,
    issuedAt: frozenIssuedAt,
    accountingDate: "2026-03-15",
  });
  assert.equal(external.number, null);
  assert.throws(
    () =>
      draft.issue({
        number: 2,
        issuedAt: frozenIssuedAt,
        accountingDate: "2026-02-30",
      }),
    (error) => assertDomainError(error, "InvalidInvoiceAccountingDateError", InvoiceError),
  );
  assert.throws(
    () =>
      draft.issue({
        number: 2,
        issuedAt: new Date("invalid"),
        accountingDate: "2026-03-15",
      }),
    (error) => assertDomainError(error, "InvalidInvoiceIssuedAtError", InvoiceError),
  );
  const noSeries = invoiceOf({ id: "inv-no-series", lines: [line], seriesId: null });
  assert.throws(
    () => noSeries.issue({ number: 1, issuedAt: frozenIssuedAt, accountingDate: "2026-03-15" }),
    (error) => assertDomainError(error, "InvalidInvoiceNumberError", InvoiceError),
  );
});
