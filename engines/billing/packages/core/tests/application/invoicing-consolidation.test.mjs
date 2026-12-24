import test from "node:test";
import assert from "node:assert/strict";
import { Currency, Money } from "@pazos-dev/money";

import { dec } from "../support/fixtures.mjs";

import { InvoiceError } from "../../dist/index.js";
import { createFakeInvoicing } from "../support/invoice-fakes.mjs";
import { createFakePurchases } from "../support/purchase-fakes.mjs";
import { createFakeSales } from "../support/sales-fakes.mjs";
import { line } from "../support/sales-app-fixtures.mjs";
import {
  assertDomainError,
  confirmedPurchase,
  confirmedSale,
  createDraft,
  draftDto,
} from "../support/invoicing-app.mjs";

test("invoice commands: consolidation compatibility and purchase supplier vouchers", async () => {
  const sales = createFakeSales();
  const purchases = createFakePurchases();
  const invoicing = createFakeInvoicing();
  await confirmedSale(sales, "sale-a");
  await confirmedSale(sales, "sale-b");

  const consolidated = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({
      id: "inv-cons",
      lines: [
        {
          lineId: "il-1",
          sources: [
            { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("1") },
          ],
        },
        {
          lineId: "il-2",
          sources: [
            { sourceType: "sale", sourceId: "sale-b", sourceLineId: "l1", quantity: dec("1") },
          ],
        },
      ],
    }),
  );
  assert.equal(consolidated.lines.length, 2);

  await confirmedSale(sales, "sale-other-party", { partyId: "party-2" });
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-party",
          lines: [
            {
              lineId: "il-1",
              sources: [
                { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("1") },
              ],
            },
            {
              lineId: "il-2",
              sources: [
                {
                  sourceType: "sale",
                  sourceId: "sale-other-party",
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
              ],
            },
          ],
        }),
      ),
    (error) => assertDomainError(error, "InvoiceConsolidationPartyMismatchError", InvoiceError),
  );

  await confirmedSale(sales, "sale-tax-inclusive", { pricesIncludeTaxes: true });
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-prices",
          lines: [
            {
              lineId: "il-1",
              sources: [
                { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("1") },
              ],
            },
            {
              lineId: "il-2",
              sources: [
                {
                  sourceType: "sale",
                  sourceId: "sale-tax-inclusive",
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
              ],
            },
          ],
        }),
      ),
    (error) =>
      assertDomainError(error, "InvoiceConsolidationPricesIncludeTaxesMismatchError", InvoiceError),
  );

  const USD = Currency.create("USD", 2);
  await confirmedSale(sales, "sale-usd", {
    currency: USD,
    lines: [
      line("10.00", "l1", {
        quantity: dec("1"),
        unitPrice: {
          kind: "reference",
          source: "list",
          referenceId: "list-usd",
          referencePrice: Money.fromDecimal("10.00", USD),
        },
      }),
    ],
  });
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-currency",
          lines: [
            {
              lineId: "il-1",
              sources: [
                { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("1") },
              ],
            },
            {
              lineId: "il-2",
              sources: [
                {
                  sourceType: "sale",
                  sourceId: "sale-usd",
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
              ],
            },
          ],
        }),
      ),
    (error) => assertDomainError(error, "InvoiceConsolidationCurrencyMismatchError", InvoiceError),
  );

  await confirmedSale(sales, "sale-different-price", {
    lines: [line("12.00", "l1", { quantity: dec("1") })],
  });
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-line-snap",
          lines: [
            {
              lineId: "il-1",
              sources: [
                {
                  sourceType: "sale",
                  sourceId: "sale-different-price",
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
                { sourceType: "sale", sourceId: "sale-a", sourceLineId: "l1", quantity: dec("1") },
              ],
            },
          ],
        }),
      ),
    (error) => assertDomainError(error, "InvoiceLineSourceSnapshotMismatchError", InvoiceError),
  );

  await confirmedPurchase(purchases, "purchase-1");
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-purchase-missing",
          direction: "purchase",
          counterparty: { partyId: "supplier-1", name: "Supplier SA" },
          sourceType: "purchase",
          sourceId: "purchase-1",
          quantity: dec("1"),
        }),
      ),
    (error) => assertDomainError(error, "SupplierVoucherRequiredError", InvoiceError),
  );
  const voucher = { typeCode: "CFE", series: "A", number: "000123" };
  const purchaseInvoice = await createDraft(
    invoicing,
    sales,
    purchases,
    draftDto({
      id: "inv-purchase-1",
      direction: "purchase",
      counterparty: { partyId: "supplier-1", name: "Supplier SA" },
      sourceType: "purchase",
      sourceId: "purchase-1",
      quantity: dec("1"),
      supplierVoucher: voucher,
    }),
  );
  assert.equal(purchaseInvoice.supplierVoucher.number, "000123");
  await assert.rejects(
    () =>
      createDraft(
        invoicing,
        sales,
        purchases,
        draftDto({
          id: "inv-purchase-2",
          direction: "purchase",
          counterparty: { partyId: "supplier-1", name: "Supplier SA" },
          sourceType: "purchase",
          sourceId: "purchase-1",
          quantity: dec("1"),
          supplierVoucher: voucher,
        }),
      ),
    (error) => assertDomainError(error, "DuplicateSupplierVoucherError", InvoiceError),
  );
});
