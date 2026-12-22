import { QuoteError, SaleError } from "../../domain/sales/index.js";
import type { QuoteStatus, SaleStatus } from "../../domain/sales/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { ListQuotesQuery, ListSalesQuery, QuoteDto, SaleDto } from "./dto.js";
import { toQuoteDto, toSaleDto } from "./mappers.js";
import type { QuoteFilter, QuoteReader, SaleFilter, SaleReader } from "./ports.js";

const QUOTE_STATUSES: readonly QuoteStatus[] = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "cancelled",
];
const SALE_STATUSES: readonly SaleStatus[] = ["draft", "confirmed", "closed", "cancelled"];

/** Consultas CQRS independientes y keyset sobre presupuestos. */
export class QuoteQueries {
  private constructor() {}

  static async get(reader: QuoteReader, id: string): Promise<QuoteDto | null> {
    const quoteId = requireQuoteId(id);
    const quote = await reader.findById(quoteId);
    return quote === null ? null : toQuoteDto(quote);
  }

  static async list(reader: QuoteReader, query: ListQuotesQuery): Promise<KeysetPage<QuoteDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = quoteFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toQuoteDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }

  static async getRevision(
    reader: QuoteReader,
    quoteId: string,
    revision: number,
  ): Promise<QuoteDto | null> {
    const id = requireQuoteId(quoteId);
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
      throw QuoteError.invalidRevision();
    }
    const quote = await reader.findRevision(id, revision);
    return quote === null ? null : toQuoteDto(quote);
  }

  static async listRevisions(reader: QuoteReader, quoteId: string): Promise<readonly QuoteDto[]> {
    const id = requireQuoteId(quoteId);
    const revisions = await reader.listRevisions(id);
    return Object.freeze(revisions.map(toQuoteDto));
  }
}

/** Consultas CQRS independientes y keyset sobre ventas. */
export class SaleQueries {
  private constructor() {}

  static async get(reader: SaleReader, id: string): Promise<SaleDto | null> {
    const saleId = requireSaleId(id);
    const sale = await reader.findById(saleId);
    return sale === null ? null : toSaleDto(sale);
  }

  static async list(reader: SaleReader, query: ListSalesQuery): Promise<KeysetPage<SaleDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = saleFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toSaleDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }
}

function quoteFilter(query: ListQuotesQuery): QuoteFilter {
  if (
    query.direction !== undefined &&
    query.direction !== "sale" &&
    query.direction !== "purchase"
  ) {
    throw QuoteError.invalidFilter("direction must be sale or purchase");
  }
  if (query.status !== undefined && !QUOTE_STATUSES.includes(query.status)) {
    throw QuoteError.invalidFilter(`unsupported status ${String(query.status)}`);
  }
  const partyId = optionalPartyId(query.partyId, (detail) => QuoteError.invalidFilter(detail));
  return {
    ...(query.direction === undefined ? {} : { direction: query.direction }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(partyId === null ? {} : { partyId }),
  };
}

function saleFilter(query: ListSalesQuery): SaleFilter {
  if (query.status !== undefined && !SALE_STATUSES.includes(query.status)) {
    throw SaleError.invalidFilter(`unsupported status ${String(query.status)}`);
  }
  const partyId = optionalPartyId(query.partyId, (detail) => SaleError.invalidFilter(detail));
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(partyId === null ? {} : { partyId }),
  };
}

function optionalPartyId(value: unknown, create: (detail: string) => Error): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw create("partyId must be a non-empty string when present");
  }
  return value.trim();
}

function requireQuoteId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw QuoteError.invalidId();
  }
  return value.trim();
}

function requireSaleId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw SaleError.invalidId();
  }
  return value.trim();
}
