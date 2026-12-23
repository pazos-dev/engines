import {
  CompanyScope,
  DocumentSeriesCommands,
  InvoiceCommands,
  SaleCommands,
} from "@pazos-dev/billing-core";

import { UYU, dec, money, standardTaxes } from "./fixtures.mjs";

export const FIXED_NOW = new Date("2026-03-15T12:00:00.000Z");
export const FIXED_CLOCK = Object.freeze({ now: () => new Date(FIXED_NOW.getTime()) });

export function scopeFor(companyId) {
  return CompanyScope.from({ companyId });
}

export function issuanceContext(db) {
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
    clock: FIXED_CLOCK,
  };
}

export async function createConfirmedSaleLine(db, scope, saleId, quantity) {
  return db.unitOfWork.run(scope, async () => {
    const created = await SaleCommands.create(db.saleWriter, {
      id: saleId,
      counterparty: { partyId: "party-1", name: "ACME" },
      currency: UYU,
      pricesIncludeTaxes: false,
      lines: [
        {
          lineId: "l1",
          kind: "service",
          sellableId: "svc-1",
          quantity: dec(String(quantity)),
          unitPrice: {
            kind: "reference",
            source: "list",
            referenceId: "list-1",
            referencePrice: money("10.00"),
          },
          taxes: standardTaxes(),
        },
      ],
    });
    return SaleCommands.confirm(db.saleReader, db.saleWriter, null, {
      saleId: created.id,
      expectedRevision: created.revision,
    });
  });
}

export async function registerSaleSeries(db, scope, seriesId, rangeTo) {
  return db.unitOfWork.run(scope, () =>
    DocumentSeriesCommands.register(db.documentSeriesWriter, {
      id: seriesId,
      documentType: "sale-invoice",
      seriesCode: "B",
      numbering: "internal",
      rangeFrom: 1,
      rangeTo,
    }),
  );
}

export async function createSaleInvoiceDrafts(db, scope, { prefix, count, sourceId, seriesId }) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const id = `${prefix}-inv-${String(index)}`;
    await db.unitOfWork.run(scope, () =>
      InvoiceCommands.createDraft(
        db.invoiceWriter,
        db.saleReader,
        db.purchaseReader,
        db.documentSeriesReader,
        db.sourceUsageStore,
        {
          id,
          direction: "sale",
          counterparty: { partyId: "party-1", name: "ACME" },
          currency: UYU,
          pricesIncludeTaxes: false,
          issuerSnapshot: { taxId: "RUT-1", name: "Issuer SA" },
          seriesId,
          lines: [
            {
              lineId: "l1",
              sources: [
                {
                  sourceType: "sale",
                  sourceId,
                  sourceLineId: "l1",
                  quantity: dec("1"),
                },
              ],
            },
          ],
        },
      ),
    );
    ids.push(id);
  }
  return Object.freeze(ids);
}

export async function seedIssuanceCase(db, scope, { prefix, invoices, capacity, seriesRangeTo }) {
  const saleId = `${prefix}-sale`;
  const seriesId = `${prefix}-series`;
  await createConfirmedSaleLine(db, scope, saleId, capacity);
  await registerSaleSeries(db, scope, seriesId, seriesRangeTo ?? invoices);
  const invoiceIds = await createSaleInvoiceDrafts(db, scope, {
    prefix,
    count: invoices,
    sourceId: saleId,
    seriesId,
  });
  return Object.freeze({ saleId, seriesId, invoiceIds });
}

export async function issueSaleInvoice(db, scope, invoiceId, idempotencyKey) {
  return db.unitOfWork.run(scope, () =>
    InvoiceCommands.issueInvoice(issuanceContext(db), invoiceId, {
      idempotencyKey,
      paymentPlan: { dueDate: "2026-04-01" },
    }),
  );
}
