import { Money } from "@pazos-dev/money";

import {
  DocumentSeriesError,
  NoteAllocator,
  NoteError,
  type DocumentType,
  type Invoice,
  type NoteKind,
  type NoteLine,
} from "../../domain/index.js";
import { isIsoDate } from "../../domain/shared/rules/iso-date.js";
import type { IssueNoteDto } from "./dto.js";
import type { FiscalSeriesInfo } from "../fiscal/index.js";
import type { CreditAccumulatorSeed, CreditLineState, NoteIssuanceContext } from "./ports.js";

export interface ResolvedLine {
  readonly invoiceLineId: string;
  readonly sourceLine: Invoice["lines"][number];
  readonly amount: Money;
}

export interface LineAllocation {
  readonly line: NoteLine;
  readonly state: CreditLineState | null;
}

export async function resolveReturnId(
  context: NoteIssuanceContext,
  rawReturnId: string | null | undefined,
  invoice: Invoice,
): Promise<string | null> {
  if (rawReturnId === undefined || rawReturnId === null) return null;
  const returnId = requireText(rawReturnId, NoteError.invalidReturnId);
  const linked = await context.returns.findById(returnId);
  if (linked === null) {
    throw NoteError.returnNotFound(returnId);
  }
  const expected = invoice.direction === "sale" ? "customer" : "supplier";
  if (linked.direction !== expected) {
    throw NoteError.returnDirectionMismatch(returnId, linked.direction);
  }
  return returnId;
}

export function resolveLines(invoice: Invoice, dto: IssueNoteDto): readonly ResolvedLine[] {
  const seen = new Set<string>();
  return Object.freeze(
    dto.lines.map((input) => {
      if (typeof input !== "object" || input === null) {
        throw NoteError.invalidLine("each line must be an object");
      }
      const invoiceLineId = requireText(input.invoiceLineId, () =>
        NoteError.invalidLine("invoiceLineId must be a non-empty string"),
      );
      if (seen.has(invoiceLineId)) {
        throw NoteError.duplicateLine(invoiceLineId);
      }
      seen.add(invoiceLineId);
      const sourceLine = invoice.lines.find((line) => line.lineId === invoiceLineId);
      if (sourceLine === undefined) {
        throw NoteError.sourceLineNotFound(invoice.id, invoiceLineId);
      }
      if (!(input.amount instanceof Money)) {
        throw NoteError.invalidAmount("amount must be a Money");
      }
      if (!input.amount.currency.equals(invoice.currency)) {
        throw NoteError.invalidAmount("amount must use the invoice currency");
      }
      if (input.amount.minorUnits <= 0n) {
        throw NoteError.invalidAmount("amount must be greater than zero");
      }
      return { invoiceLineId, sourceLine, amount: input.amount };
    }),
  );
}

export async function allocateLines(
  context: NoteIssuanceContext,
  kind: NoteKind,
  invoice: Invoice,
  resolved: readonly ResolvedLine[],
): Promise<readonly LineAllocation[]> {
  if (kind === "debit") {
    return Object.freeze(
      resolved.map((entry) => ({
        line: NoteAllocator.allocate({
          kind,
          sourceLine: entry.sourceLine,
          amount: entry.amount,
        }).line,
        state: null,
      })),
    );
  }
  const seeds: CreditAccumulatorSeed[] = resolved
    .map((entry) => ({
      invoiceId: invoice.id,
      invoiceLineId: entry.invoiceLineId,
      currency: invoice.currency,
      eligible: entry.sourceLine.total,
    }))
    .toSorted((left, right) =>
      left.invoiceLineId < right.invoiceLineId
        ? -1
        : left.invoiceLineId > right.invoiceLineId
          ? 1
          : 0,
    );
  const locked = await context.creditAccumulator.lock(seeds);
  const byLine = new Map(locked.map((state) => [state.invoiceLineId, state]));
  const allocations = resolved.map((entry) => {
    const state = byLine.get(entry.invoiceLineId);
    if (state === undefined) {
      throw new Error(`invariant: credit accumulator ${entry.invoiceLineId} was not locked`);
    }
    const allocation = NoteAllocator.allocate({
      kind,
      sourceLine: entry.sourceLine,
      amount: entry.amount,
      credited: state,
    });
    if (allocation.credited === null) {
      throw new Error("invariant: credit allocation returned no accumulated state");
    }
    const nextState: CreditLineState = Object.freeze({
      invoiceId: state.invoiceId,
      invoiceLineId: state.invoiceLineId,
      currency: state.currency,
      eligible: state.eligible,
      net: allocation.credited.net,
      taxes: allocation.credited.taxes,
      total: allocation.credited.total,
    });
    return { line: allocation.line, state: nextState };
  });
  return Object.freeze(allocations);
}

export async function resolveNoteSeries(
  context: NoteIssuanceContext,
  invoice: Invoice,
  kind: NoteKind,
  seriesId: string | null,
): Promise<{ readonly number: number | null; readonly series: FiscalSeriesInfo }> {
  if (seriesId === null) {
    return {
      number: null,
      series: { seriesId: null, seriesCode: null, numbering: null },
    };
  }
  const series = await context.series.findById(seriesId);
  if (series === null) {
    throw DocumentSeriesError.notFound(seriesId);
  }
  const expected: DocumentType =
    invoice.direction === "sale"
      ? kind === "credit"
        ? "sale-credit-note"
        : "sale-debit-note"
      : kind === "credit"
        ? "purchase-credit-note"
        : "purchase-debit-note";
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

export function requireIsoDate(value: unknown, field: "accountingDate" | "dueDate"): string {
  if (!isIsoDate(value)) {
    throw NoteError.invalidDate(field);
  }
  return value;
}

export function normalizeSeriesId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw NoteError.invalidSeriesId();
  }
  return value.trim();
}

export function requireClockDate(value: unknown): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw NoteError.invalidDate("issuedAt");
  }
  return new Date(value.getTime());
}

export function requireText(value: unknown, create: () => NoteError): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw create();
  }
  return value.trim();
}

export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw NoteError.invalidIdempotencyKey();
  }
  return value;
}

export function storedNoteId(result: unknown, resultRef: string | null): string | null {
  if (typeof result === "object" && result !== null && "noteId" in result) {
    const id = (result as { readonly noteId?: unknown }).noteId;
    if (typeof id === "string" && id.trim() !== "") return id;
  }
  if (typeof resultRef === "string" && resultRef.trim() !== "") return resultRef;
  return null;
}

export function normalizeForFingerprint(value: unknown): unknown {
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
