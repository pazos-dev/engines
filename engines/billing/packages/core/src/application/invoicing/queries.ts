import { DocumentSeriesError, InvoiceError } from "../../domain/index.js";
import type { InvoiceDirection, InvoiceStatus } from "../../domain/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { DocumentSeriesDto, InvoiceDto, ListInvoicesQuery } from "./dto.js";
import { toDocumentSeriesDto, toInvoiceDto } from "./mappers.js";
import type { DocumentSeriesReader, InvoiceFilter, InvoiceReader } from "./ports.js";

const INVOICE_STATUSES: readonly InvoiceStatus[] = ["draft", "issued"];

/** Consultas CQRS y keyset de facturas por la empresa del ambito activo. */
export class InvoiceQueries {
  private constructor() {}

  static async get(reader: InvoiceReader, id: string): Promise<InvoiceDto | null> {
    const invoiceId = requireInvoiceId(id);
    const invoice = await reader.findById(invoiceId);
    return invoice === null ? null : toInvoiceDto(invoice);
  }

  static async list(
    reader: InvoiceReader,
    query: ListInvoicesQuery,
  ): Promise<KeysetPage<InvoiceDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = invoiceFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toInvoiceDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }
}

/** Consultas de series documentales configuradas por empresa. */
export class DocumentSeriesQueries {
  private constructor() {}

  static async get(reader: DocumentSeriesReader, id: string): Promise<DocumentSeriesDto | null> {
    if (typeof id !== "string" || id.trim() === "") {
      throw DocumentSeriesError.invalidId();
    }
    const series = await reader.findById(id.trim());
    return series === null ? null : toDocumentSeriesDto(series);
  }

  static async list(reader: DocumentSeriesReader): Promise<readonly DocumentSeriesDto[]> {
    const series = await reader.list();
    return Object.freeze(series.map(toDocumentSeriesDto));
  }
}

function invoiceFilter(query: ListInvoicesQuery): InvoiceFilter {
  if (query.status !== undefined && !INVOICE_STATUSES.includes(query.status)) {
    throw InvoiceError.invalidFilter(`unsupported status ${String(query.status)}`);
  }
  if (
    query.direction !== undefined &&
    query.direction !== "sale" &&
    query.direction !== "purchase"
  ) {
    throw InvoiceError.invalidFilter("direction must be sale or purchase");
  }
  const partyId = optionalPartyId(query.partyId);
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.direction === undefined ? {} : { direction: query.direction as InvoiceDirection }),
    ...(partyId === null ? {} : { partyId }),
  };
}

function optionalPartyId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidFilter("partyId must be a non-empty string when present");
  }
  return value.trim();
}

function requireInvoiceId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidId();
  }
  return value.trim();
}
