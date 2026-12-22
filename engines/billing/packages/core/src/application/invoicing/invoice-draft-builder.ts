import { Currency } from "@pazos-dev/money";
import type { Decimal } from "@pazos-dev/money";

import {
  DocumentSeriesError,
  InvoiceError,
  InvoiceLine,
  InvoiceLineSnapshot,
  InvoiceLineSource,
  IssuerSnapshot,
  PartySnapshot,
  SourceLineUsage,
  SourceUsageAllocator,
  sourceKeyOf,
  type InvoiceDirection,
  type InvoiceTerms,
  type SourceLineRef,
} from "../../domain/index.js";
import type { InvoiceDraftDto } from "./dto.js";
import type { DocumentSeriesReader, SourceUsageStore } from "./ports.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { SaleReader } from "../sales/index.js";
import { resolveSource, type ResolvedSource } from "./source-resolution.js";

export interface DraftBuilderContext {
  readonly sales: SaleReader;
  readonly purchases: PurchaseReader;
  readonly series: DocumentSeriesReader;
  readonly usage: SourceUsageStore;
}

export interface SourceConsumptionRequest {
  readonly sourceType: "sale" | "purchase";
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly quantity: Decimal;
}

interface RequestedSource {
  readonly input: SourceConsumptionRequest;
  readonly resolved: ResolvedSource;
}

interface RequestedLine {
  readonly lineId: string;
  readonly sources: readonly RequestedSource[];
}

/** Construye los terminos del borrador validando consolidacion y consumo ya comprometido. */
export async function buildInvoiceTerms(
  dto: InvoiceDraftDto,
  direction: InvoiceDirection,
  context: DraftBuilderContext,
): Promise<InvoiceTerms> {
  const counterparty = new PartySnapshot(dto.counterparty);
  if (!(dto.currency instanceof Currency)) {
    throw InvoiceError.invalidCurrency();
  }
  const currency = dto.currency;
  const pricesIncludeTaxes = dto.pricesIncludeTaxes ?? false;
  if (typeof pricesIncludeTaxes !== "boolean") {
    throw InvoiceError.invalidPricesIncludeTaxes();
  }
  const issuerSnapshot = new IssuerSnapshot(dto.issuerSnapshot);
  const seriesId = await resolveSeriesId(dto.seriesId, direction, context.series);
  if (!Array.isArray(dto.lines) || dto.lines.length === 0) {
    throw InvoiceError.invalidLines("an invoice needs at least one line");
  }

  const requestedLines: RequestedLine[] = [];
  const uniqueRefs = new Map<string, SourceLineRef & { currency: Currency }>();
  for (const lineInput of dto.lines) {
    if (typeof lineInput.lineId !== "string" || lineInput.lineId.trim() === "") {
      throw InvoiceError.invalidLineId("lineId must be a non-empty string");
    }
    if (!Array.isArray(lineInput.sources) || lineInput.sources.length === 0) {
      throw InvoiceError.invalidLine(`invoice line ${lineInput.lineId} needs at least one source`);
    }
    const sources: RequestedSource[] = [];
    for (const sourceInput of lineInput.sources) {
      const resolved = await resolveSource(
        context.sales,
        context.purchases,
        direction,
        sourceInput,
      );
      validateCompatibility(resolved, counterparty.partyId, currency, pricesIncludeTaxes);
      sources.push({ input: sourceInput, resolved });
      uniqueRefs.set(sourceKeyOf(resolved.snapshot), {
        sourceType: resolved.snapshot.sourceType,
        sourceId: resolved.snapshot.sourceId,
        sourceLineId: resolved.snapshot.sourceLineId,
        currency: resolved.currency,
      });
    }
    requestedLines.push({ lineId: lineInput.lineId, sources });
  }

  const existingRows =
    uniqueRefs.size === 0 ? [] : await context.usage.read([...uniqueRefs.values()]);
  const pending = new Map<string, SourceLineUsage>();
  for (const row of existingRows) pending.set(sourceKeyOf(row), row);

  const lines: InvoiceLine[] = [];
  for (const requested of requestedLines) {
    let lineSnapshot: InvoiceLineSnapshot | null = null;
    const sourceAllocations: InvoiceLineSource[] = [];
    for (const entry of requested.sources) {
      const snapshot = snapshotOf(entry.resolved);
      if (lineSnapshot === null) {
        lineSnapshot = snapshot;
      } else if (!lineSnapshot.equals(snapshot)) {
        throw InvoiceError.sourceSnapshotMismatch(requested.lineId.trim());
      }
      const sourceSnapshot = entry.resolved.snapshot;
      const key = sourceKeyOf(sourceSnapshot);
      const consumed =
        pending.get(key) ??
        SourceLineUsage.zero(
          {
            sourceType: sourceSnapshot.sourceType,
            sourceId: sourceSnapshot.sourceId,
            sourceLineId: sourceSnapshot.sourceLineId,
          },
          sourceSnapshot.currency,
        );
      const allocation = SourceUsageAllocator.allocate(
        sourceSnapshot,
        consumed,
        entry.input.quantity,
      );
      pending.set(key, SourceUsageAllocator.apply(consumed, allocation));
      sourceAllocations.push(new InvoiceLineSource(allocation));
    }
    if (lineSnapshot === null) {
      throw InvoiceError.invalidLine(`invoice line ${requested.lineId} needs at least one source`);
    }
    lines.push(
      new InvoiceLine({
        lineId: requested.lineId,
        snapshot: lineSnapshot,
        sources: sourceAllocations,
      }),
    );
  }

  return {
    counterparty,
    currency,
    pricesIncludeTaxes,
    issuerSnapshot,
    seriesId,
    supplierVoucher: dto.supplierVoucher,
    lines,
  };
}

/** Consume cupo de lineas confirmadas con bloqueo; devuelve las imputaciones en orden. */
export async function consumeSourceCapacity(
  context: Omit<DraftBuilderContext, "series">,
  requests: readonly SourceConsumptionRequest[],
): Promise<readonly SourceLineUsage[]> {
  if (!Array.isArray(requests)) {
    throw InvoiceError.invalidLines("source requests must be an array");
  }
  if (requests.length === 0) {
    return Object.freeze([]);
  }
  const resolvedRequests: RequestedSource[] = [];
  const seeds = new Map<string, SourceLineRef & { currency: Currency }>();
  for (const request of requests) {
    const resolved = await resolveSource(
      context.sales,
      context.purchases,
      request.sourceType,
      request,
    );
    const snapshot = resolved.snapshot;
    resolvedRequests.push({ input: request, resolved });
    seeds.set(sourceKeyOf(snapshot), {
      sourceType: snapshot.sourceType,
      sourceId: snapshot.sourceId,
      sourceLineId: snapshot.sourceLineId,
      currency: resolved.currency,
    });
  }
  const locked = await context.usage.lock([...seeds.values()]);
  const pending = new Map<string, SourceLineUsage>();
  for (const row of locked) pending.set(sourceKeyOf(row), row);
  const touched = new Map<string, SourceLineUsage>();
  const allocations: SourceLineUsage[] = [];
  for (const requested of resolvedRequests) {
    const snapshot = requested.resolved.snapshot;
    const key = sourceKeyOf(snapshot);
    const consumed =
      pending.get(key) ??
      SourceLineUsage.zero(
        {
          sourceType: snapshot.sourceType,
          sourceId: snapshot.sourceId,
          sourceLineId: snapshot.sourceLineId,
        },
        snapshot.currency,
      );
    const allocation = SourceUsageAllocator.allocate(snapshot, consumed, requested.input.quantity);
    const updated = SourceUsageAllocator.apply(consumed, allocation);
    pending.set(key, updated);
    touched.set(key, updated);
    allocations.push(allocation);
  }
  await context.usage.save(
    [...touched.entries()]
      .toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([, usage]) => usage),
  );
  return Object.freeze(allocations);
}

async function resolveSeriesId(
  value: string | null | undefined,
  direction: InvoiceDirection,
  seriesReader: DocumentSeriesReader,
): Promise<string | null> {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidSeriesId();
  }
  const id = value.trim();
  const series = await seriesReader.findById(id);
  if (series === null) {
    throw DocumentSeriesError.notFound(id);
  }
  const expected = direction === "sale" ? "sale-invoice" : "purchase-invoice";
  if (series.documentType !== expected) {
    throw DocumentSeriesError.typeMismatch(series.id, expected, series.documentType);
  }
  return series.id;
}

function validateCompatibility(
  resolved: ResolvedSource,
  partyId: string,
  currency: Currency,
  pricesIncludeTaxes: boolean,
): void {
  if (resolved.partyId !== partyId) {
    throw InvoiceError.consolidationPartyMismatch(
      `source ${resolved.snapshot.sourceId} party ${resolved.partyId} differs from ${partyId}`,
    );
  }
  if (!resolved.currency.equals(currency)) {
    throw InvoiceError.consolidationCurrencyMismatch(
      `source ${resolved.snapshot.sourceId} currency ${resolved.currency.code} differs from ${currency.code}`,
    );
  }
  if (resolved.pricesIncludeTaxes !== pricesIncludeTaxes) {
    throw InvoiceError.consolidationPricesIncludeTaxesMismatch(
      `source ${resolved.snapshot.sourceId} pricesIncludeTaxes differs from the invoice`,
    );
  }
}

function snapshotOf(resolved: ResolvedSource): InvoiceLineSnapshot {
  const snapshot = resolved.snapshot;
  return new InvoiceLineSnapshot({
    kind: snapshot.kind,
    sellableId: snapshot.sellableId,
    description: snapshot.description,
    price: snapshot.price,
    lineDiscount: snapshot.lineDiscount,
    taxes: snapshot.taxes,
    stockEffect: snapshot.stockEffect,
  });
}
