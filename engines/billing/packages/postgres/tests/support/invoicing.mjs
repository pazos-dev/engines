import {
  DocumentSeriesCommands,
  InvoiceCommands,
  PurchaseCommands,
  SaleCommands,
} from "@pazos-dev/billing-core";

import { dec, line, money, saleDto, UYU } from "./sales.mjs";
import { purchaseDto, purchaseLine } from "./purchases.mjs";

export function taxApplication(rate = "0.21") {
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

export async function confirmedSale(db, scope, id, overrides = {}) {
  const input = saleDto({
    id,
    partyId: overrides.partyId ?? "party-1",
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    lines: overrides.lines ?? [
      line(overrides.price ?? "10.00", {
        lineId: "l1",
        quantity: overrides.quantity ?? dec("3"),
        lineDiscount: { kind: "rate", rate: dec("0.10") },
        taxes: [taxApplication()],
      }),
    ],
  });
  return db.unitOfWork.run(scope, async () => {
    const created = await SaleCommands.create(db.saleWriter, input);
    return SaleCommands.confirm(db.saleReader, db.saleWriter, db.roundingPolicies, {
      saleId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export async function confirmedPurchase(db, scope, id, overrides = {}) {
  const input = purchaseDto({
    id,
    partyId: overrides.partyId ?? "supplier-1",
    lines: overrides.lines ?? [
      purchaseLine(overrides.price ?? "10.00", {
        lineId: "l1",
        quantity: overrides.quantity ?? dec("2"),
      }),
    ],
  });
  return db.unitOfWork.run(scope, async () => {
    const created = await PurchaseCommands.create(db.purchaseWriter, input);
    return PurchaseCommands.confirm(db.purchaseReader, db.purchaseWriter, db.roundingPolicies, {
      purchaseId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export async function registerSeries(db, scope, overrides = {}) {
  return db.unitOfWork.run(scope, () =>
    DocumentSeriesCommands.register(db.documentSeriesWriter, {
      id: overrides.id ?? "series-1",
      documentType: overrides.documentType ?? "sale-invoice",
      seriesCode: overrides.seriesCode ?? "A",
      numbering: overrides.numbering ?? "internal",
      ...(overrides.rangeFrom === undefined ? {} : { rangeFrom: overrides.rangeFrom }),
      ...(overrides.rangeTo === undefined ? {} : { rangeTo: overrides.rangeTo }),
      ...(overrides.active === undefined ? {} : { active: overrides.active }),
    }),
  );
}

export function invoiceDraft(overrides = {}) {
  const direction = overrides.direction ?? "sale";
  return {
    id: overrides.id ?? "inv-1",
    direction,
    counterparty: overrides.counterparty ?? {
      partyId: direction === "sale" ? "party-1" : "supplier-1",
      name: "Counterparty",
    },
    currency: overrides.currency ?? UYU,
    pricesIncludeTaxes: overrides.pricesIncludeTaxes ?? false,
    issuerSnapshot: overrides.issuerSnapshot ?? { taxId: "RUT-1", name: "Issuer SA" },
    ...(overrides.seriesId === undefined ? {} : { seriesId: overrides.seriesId }),
    ...(overrides.supplierVoucher === undefined
      ? {}
      : { supplierVoucher: overrides.supplierVoucher }),
    lines: overrides.lines ?? [
      {
        lineId: overrides.lineId ?? "il-1",
        sources: [
          {
            sourceType: overrides.sourceType ?? direction,
            sourceId: overrides.sourceId ?? (direction === "sale" ? "sale-1" : "purchase-1"),
            sourceLineId: overrides.sourceLineId ?? "l1",
            quantity: overrides.quantity ?? dec("1"),
          },
        ],
      },
    ],
  };
}

export async function createDraft(db, scope, dto) {
  return db.unitOfWork.run(scope, () =>
    InvoiceCommands.createDraft(
      db.invoiceWriter,
      db.saleReader,
      db.purchaseReader,
      db.documentSeriesReader,
      db.sourceUsageStore,
      dto,
    ),
  );
}

export async function consume(db, scope, requests) {
  return db.unitOfWork.run(scope, () =>
    InvoiceCommands.consumeSourceCapacity(
      db.saleReader,
      db.purchaseReader,
      db.sourceUsageStore,
      requests,
    ),
  );
}

export function issuanceContext(db, overrides = {}) {
  return {
    invoices: db.invoiceReader,
    invoiceWriter: db.invoiceWriter,
    sales: db.saleReader,
    purchases: db.purchaseReader,
    series: db.documentSeriesReader,
    numbering: db.documentSeriesNumbering,
    usage: db.sourceUsageStore,
    obligations: db.obligationWriter,
    idempotency: db.idempotency,
    outbox: db.outbox,
    postingJobs: db.postingJobWriter,
    fiscalSettings: db.fiscalSettingReader,
    fiscalOperations: db.fiscalOperationWriter,
    clock: overrides.clock ?? { now: () => new Date("2026-03-15T12:00:00.000Z") },
  };
}

export async function issueInvoice(db, scope, invoiceId, options = {}) {
  const { clock, ...rest } = options;
  return db.unitOfWork.run(scope, () =>
    InvoiceCommands.issueInvoice(issuanceContext(db, { clock }), invoiceId, {
      idempotencyKey: rest.idempotencyKey ?? "issue-key-1",
      paymentPlan: rest.paymentPlan ?? { dueDate: "2026-04-01" },
      ...(rest.accountingDate === undefined ? {} : { accountingDate: rest.accountingDate }),
    }),
  );
}

export { money };
