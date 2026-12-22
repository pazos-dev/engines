import assert from "node:assert/strict";
import { PurchaseCommands, SaleCommands, InvoiceCommands } from "../../dist/index.js";
import { UYU, dec } from "./fixtures.mjs";
import { purchaseDto, purchaseLine as purchaseAppLine } from "./purchase-app-fixtures.mjs";
import { line, saleDto } from "./sales-app-fixtures.mjs";

export function assertDomainError(error, expectedName, ExpectedClass) {
  assert.ok(error instanceof ExpectedClass, `${expectedName}: wrong class ${error?.name}`);
  assert.equal(error.name, expectedName);
  return true;
}

export function vat(rate = "0.21") {
  return {
    status: "taxed",
    definition: {
      taxDefinitionId: "vat-21",
      code: "IVA21",
      name: "IVA 21%",
      rate: dec(rate),
      purchaseTreatment: "credit",
    },
  };
}

export async function confirmedSale(fakes, id, overrides = {}) {
  const input = saleDto({
    id,
    counterparty: { partyId: overrides.partyId ?? "party-1", name: "ACME" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    lines: overrides.lines ?? [
      line(overrides.price ?? "10.00", "l1", {
        quantity: dec("3"),
        lineDiscount: { kind: "rate", rate: dec("0.10") },
        taxes: [vat()],
      }),
    ],
  });
  const created = await SaleCommands.create(fakes.saleWriter, input);
  return SaleCommands.confirm(fakes.saleReader, fakes.saleWriter, fakes.roundingPolicies, {
    saleId: id,
    expectedRevision: created.revision,
  });
}

export async function confirmedPurchase(fakes, id, overrides = {}) {
  const input = purchaseDto({
    id,
    partyId: overrides.partyId ?? "supplier-1",
    lines: overrides.lines ?? [purchaseAppLine("10.00", { lineId: "l1", quantity: dec("2") })],
  });
  const created = await PurchaseCommands.create(fakes.purchaseWriter, input);
  return PurchaseCommands.confirm(fakes.purchaseReader, fakes.purchaseWriter, null, {
    purchaseId: id,
    expectedRevision: created.revision,
  });
}

export function draftDto(overrides = {}) {
  return {
    id: overrides.id ?? "inv-1",
    direction: overrides.direction ?? "sale",
    counterparty: overrides.counterparty ?? { partyId: "party-1", name: "ACME" },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    issuerSnapshot: overrides.issuerSnapshot ?? { taxId: "RUT-1", name: "Issuer SA" },
    ...(overrides.seriesId === undefined ? {} : { seriesId: overrides.seriesId }),
    ...(overrides.supplierVoucher === undefined
      ? {}
      : { supplierVoucher: overrides.supplierVoucher }),
    lines: overrides.lines ?? [
      {
        lineId: "il-1",
        sources: [
          {
            sourceType: overrides.sourceType ?? "sale",
            sourceId: overrides.sourceId ?? "sale-1",
            sourceLineId: overrides.sourceLineId ?? "l1",
            quantity: overrides.quantity ?? dec("1"),
          },
        ],
      },
    ],
  };
}

export async function createDraft(invoicing, sales, purchases, dto) {
  return invoicingWriterRun(invoicing, (writer) =>
    InvoiceCommands.createDraft(
      writer,
      sales.saleReader,
      purchases.purchaseReader,
      invoicing.documentSeriesReader,
      invoicing.usageStore,
      dto,
    ),
  );
}

function invoicingWriterRun(invoicing, work) {
  return work(invoicing.invoiceWriter);
}

export function issuanceContext(invoicing, sales, purchases, idempotency, clock) {
  return {
    invoices: invoicing.invoiceReader,
    invoiceWriter: invoicing.invoiceWriter,
    sales: sales.saleReader,
    purchases: purchases.purchaseReader,
    series: invoicing.documentSeriesReader,
    numbering: invoicing.documentSeriesNumbering,
    usage: invoicing.usageStore,
    obligations: invoicing.obligationWriter,
    idempotency,
    outbox: invoicing.outbox,
    postingJobs: invoicing.postingJobWriter,
    fiscalSettings: invoicing.fiscalSettingReader,
    fiscalOperations: invoicing.fiscalOperationWriter,
    clock,
  };
}

export async function issueDraft(
  invoicing,
  sales,
  purchases,
  idempotency,
  clock,
  invoiceId,
  options,
) {
  return InvoiceCommands.issueInvoice(
    issuanceContext(invoicing, sales, purchases, idempotency, clock),
    invoiceId,
    options,
  );
}
