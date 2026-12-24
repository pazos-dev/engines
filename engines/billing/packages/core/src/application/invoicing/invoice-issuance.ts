import { Money } from "@pazos-dev/money";

import {
  DocumentSeriesError,
  IntegrationError,
  InvoiceError,
  PaymentPlan,
  PostingJobBuilder,
  type Invoice,
  type PaymentObligation,
} from "../../domain/index.js";
import { isIsoDate, utcDateOf } from "../../domain/shared/rules/iso-date.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { IdempotencyError } from "../shared/index.js";
import { buildPostingRequestedMessage } from "../integration/index.js";
import { registerFiscalOperation, type FiscalSeriesInfo } from "../fiscal/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";
import { consumeSourceCapacity } from "./invoice-draft-builder.js";
import { toInvoiceDto } from "./mappers.js";
import type { InvoiceIssuanceContext } from "./ports.js";
import type { IssueInvoiceOptionsDto, InvoiceDto } from "./dto.js";

const ISSUE_SCOPE = "invoicing";
const ISSUE_OPERATION = "issue-invoice";

/** Emite una factura en la UoW activa: idempotencia, numero, consumo, obligaciones y outbox. */
export async function issueInvoice(
  context: InvoiceIssuanceContext,
  rawInvoiceId: string,
  options: IssueInvoiceOptionsDto,
): Promise<InvoiceDto> {
  const invoiceId = requireInvoiceId(rawInvoiceId);
  if (typeof options !== "object" || options === null) {
    throw InvoiceError.invalidIdempotencyKey();
  }
  const idempotencyKey = requireIdempotencyKey(options.idempotencyKey);
  const parts = { scope: ISSUE_SCOPE, operation: ISSUE_OPERATION, key: idempotencyKey };
  const fingerprint = sha256Hex(
    canonicalJson({
      invoiceId,
      accountingDate: options.accountingDate ?? null,
      paymentPlan: normalizeForFingerprint(options.paymentPlan),
    }),
  );
  const claim = await context.idempotency.claim({ ...parts, fingerprint });
  if (claim.status === "replayed") {
    const storedId = storedInvoiceId(claim.result, claim.resultRef);
    const existing = storedId === null ? null : await context.invoices.findById(storedId);
    if (existing === null) {
      throw IdempotencyError.recordIncomplete(ISSUE_OPERATION);
    }
    return toInvoiceDto(existing);
  }

  const current = await context.invoices.findById(invoiceId);
  if (current === null) {
    throw InvoiceError.notFound(invoiceId);
  }
  if (current.status !== "draft") {
    throw InvoiceError.alreadyIssued(current.id);
  }
  const issuedAt = requireClockDate(context.clock.now());
  const accountingDate = resolveAccountingDate(options.accountingDate, issuedAt);
  const obligations = PaymentPlan.obligations(
    {
      invoiceId: current.id,
      direction: current.direction,
      partyId: current.counterparty.partyId,
    },
    current.totals.total,
    options.paymentPlan,
  );
  const resolved = await resolveInvoiceSeries(context, current);
  const issued = current.issue({
    number: resolved.number,
    issuedAt,
    accountingDate,
  });

  const outcome = await context.invoiceWriter.issue(issued);
  if (outcome === "notFound") {
    throw InvoiceError.notFound(issued.id);
  }
  if (outcome === "alreadyIssued") {
    throw InvoiceError.alreadyIssued(issued.id);
  }

  const requests = issued.lines.flatMap((line) =>
    line.sources.map((source) => ({
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      sourceLineId: source.sourceLineId,
      quantity: source.quantity,
    })),
  );
  await consumeSourceCapacity(
    { sales: context.sales, purchases: context.purchases, usage: context.usage },
    requests,
  );
  await context.obligations.insertAll(obligations);
  await context.outbox.enqueue(buildInvoiceOutboxMessage(issued, obligations));
  const postingJob = PostingJobBuilder.fromInvoice(issued);
  const postingInsertion = await context.postingJobs.insert(postingJob);
  if (postingInsertion.status === "idTaken") {
    throw IntegrationError.jobAlreadyExists(postingJob.factId);
  }
  await context.outbox.enqueue(buildPostingRequestedMessage(postingJob));
  await registerFiscalOperation(
    {
      settings: context.fiscalSettings,
      operations: context.fiscalOperations,
      outbox: context.outbox,
    },
    { kind: "invoice", document: issued, series: resolved.series },
  );

  const done = await context.idempotency.complete({
    ...parts,
    claimId: claim.claimId,
    resultRef: issued.id,
    result: { invoiceId: issued.id },
  });
  if (!done) {
    throw IdempotencyError.recordIncomplete(ISSUE_OPERATION);
  }
  return toInvoiceDto(issued);
}

async function resolveInvoiceSeries(
  context: InvoiceIssuanceContext,
  invoice: Invoice,
): Promise<{ readonly number: number | null; readonly series: FiscalSeriesInfo }> {
  if (invoice.seriesId === null) {
    return {
      number: null,
      series: { seriesId: null, seriesCode: null, numbering: null },
    };
  }
  const series = await context.series.findById(invoice.seriesId);
  if (series === null) {
    throw DocumentSeriesError.notFound(invoice.seriesId);
  }
  const expected = invoice.direction === "sale" ? "sale-invoice" : "purchase-invoice";
  if (series.documentType !== expected) {
    throw DocumentSeriesError.typeMismatch(series.id, expected, series.documentType);
  }
  const info: FiscalSeriesInfo = {
    seriesId: series.id,
    seriesCode: series.seriesCode,
    numbering: series.numbering,
  };
  if (series.numbering === "external") return { number: null, series: info };
  return { number: await context.numbering.assignNextNumber(series.id), series: info };
}

function resolveAccountingDate(value: string | undefined, issuedAt: Date): string {
  if (value === undefined) return utcDateOf(issuedAt);
  if (!isIsoDate(value)) {
    throw InvoiceError.invalidAccountingDate("accountingDate must be a valid YYYY-MM-DD date");
  }
  return value;
}

function requireClockDate(value: unknown): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw InvoiceError.invalidIssuedAt();
  }
  return new Date(value.getTime());
}

function requireInvoiceId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidId();
  }
  return value.trim();
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw InvoiceError.invalidIdempotencyKey();
  }
  return value;
}

function storedInvoiceId(result: unknown, resultRef: string | null): string | null {
  if (typeof result === "object" && result !== null && "invoiceId" in result) {
    const id = (result as { readonly invoiceId?: unknown }).invoiceId;
    if (typeof id === "string" && id.trim() !== "") return id;
  }
  if (typeof resultRef === "string" && resultRef.trim() !== "") return resultRef;
  return null;
}

function normalizeForFingerprint(value: unknown): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Money) {
    return {
      minorUnits: value.minorUnits.toString(),
      currency: value.currency.toJSON(),
    };
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(normalizeForFingerprint);
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    for (const [key, entry] of entries) {
      if (entry !== undefined) result[key] = normalizeForFingerprint(entry);
    }
    return result;
  }
  return String(value);
}

export function buildInvoiceOutboxMessage(
  invoice: Invoice,
  obligations: readonly PaymentObligation[],
): OutboxMessageRequest {
  const sale = invoice.direction === "sale";
  const suffix = sale ? "issued" : "registered";
  const topic = sale ? "billing.invoice-issued" : "billing.purchase-invoice-registered";
  return {
    id: `${sale ? "invoice-issued" : "purchase-invoice-registered"}:${invoice.id}`,
    topic,
    aggregateId: invoice.id,
    idempotencyKey: `invoice:${invoice.id}:${suffix}`,
    payload: {
      payloadVersion: 1,
      invoiceId: invoice.id,
      direction: invoice.direction,
      status: invoice.status,
      seriesId: invoice.seriesId,
      number: invoice.number,
      issuedAt: invoice.issuedAt === null ? null : invoice.issuedAt.toISOString(),
      accountingDate: invoice.accountingDate,
      currency: { code: invoice.currency.code, scale: invoice.currency.scale },
      counterparty: {
        partyId: invoice.counterparty.partyId,
        name: invoice.counterparty.name,
        taxId: invoice.counterparty.taxId,
        taxCondition: invoice.counterparty.taxCondition,
        address: invoice.counterparty.address,
      },
      issuerSnapshot: invoice.issuerSnapshot.value,
      supplierVoucher:
        invoice.supplierVoucher === null
          ? null
          : {
              typeCode: invoice.supplierVoucher.typeCode,
              series: invoice.supplierVoucher.series,
              number: invoice.supplierVoucher.number,
            },
      totals: {
        lineDiscounts: moneyPayload(invoice.totals.lineDiscounts),
        globalDiscounts: moneyPayload(invoice.totals.globalDiscounts),
        net: moneyPayload(invoice.totals.net),
        taxes: moneyPayload(invoice.totals.taxes),
        total: moneyPayload(invoice.totals.total),
      },
      obligations: obligations.map((obligation) => ({
        id: obligation.id,
        sequence: obligation.sequence,
        direction: obligation.direction,
        partyId: obligation.partyId,
        dueDate: obligation.dueDate,
        kind: obligation.kind,
        amount: moneyPayload(obligation.amount),
      })),
      lines: invoice.lines.map((line) => ({
        lineId: line.lineId,
        kind: line.snapshot.kind,
        sellableId: line.snapshot.sellableId,
        description: line.snapshot.description,
        quantity: line.quantity.toDecimal(),
        net: moneyPayload(line.net),
        totalTax: moneyPayload(line.totalTax),
        total: moneyPayload(line.total),
        sources: line.sources.map((source) => ({
          sourceType: source.sourceType,
          sourceId: source.sourceId,
          sourceLineId: source.sourceLineId,
          quantity: source.quantity.toDecimal(),
        })),
      })),
    },
  };
}

function moneyPayload(value: Money): { readonly minorUnits: string; readonly currency: unknown } {
  return { minorUnits: value.minorUnits.toString(), currency: value.currency.toJSON() };
}
