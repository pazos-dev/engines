import { RoundingPolicy } from "../../domain/calculation/index.js";
import {
  PartySnapshot,
  Quote,
  QuoteError,
  QuoteLine,
  Sale,
  SaleError,
  SaleLine,
} from "../../domain/sales/index.js";
import type { QuoteTerms } from "../../domain/sales/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import type { IdempotencyStore } from "../shared/idempotency/index.js";
import { IdempotencyError } from "../shared/index.js";
import type {
  AcceptQuoteDto,
  ConvertQuoteDto,
  CreateQuoteDto,
  MarkQuoteExpiredDto,
  QuoteDraftDto,
  QuoteDto,
  QuoteRevisionCommandDto,
  SaleDto,
  UpdateQuoteDto,
} from "./dto.js";
import { toQuoteDto, toSaleDto } from "./mappers.js";
import type {
  QuoteReader,
  QuoteWriter,
  RevisionUpdateOutcome,
  SaleReader,
  SaleWriter,
} from "./ports.js";

const CONVERT_SCOPE = "sales";
const CONVERT_OPERATION = "convert-quote";

/** Comandos CQRS explicitos del presupuesto y de su conversion idempotente a venta. */
export class QuoteCommands {
  private constructor() {}

  static async create(writer: QuoteWriter, dto: CreateQuoteDto): Promise<QuoteDto> {
    const quote = new Quote({
      id: dto.id,
      direction: dto.direction,
      ...parseQuoteTerms(dto),
      status: "draft",
      revision: 1,
    });
    await writer.insert(quote);
    return toQuoteDto(quote);
  }

  static async update(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: UpdateQuoteDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const terms = parseQuoteTerms(dto);
    const current = await requireQuote(reader, quoteId);
    const next = current.update(dto.expectedRevision, terms);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async send(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: QuoteRevisionCommandDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.send(dto.expectedRevision);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async accept(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: AcceptQuoteDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.accept(dto.expectedRevision, dto.now);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async reject(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: QuoteRevisionCommandDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.reject(dto.expectedRevision);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async markExpired(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: MarkQuoteExpiredDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.markExpired(dto.expectedRevision, dto.now);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async cancel(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: QuoteRevisionCommandDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.cancel(dto.expectedRevision);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    return toQuoteDto(next);
  }

  static async revise(
    reader: QuoteReader,
    writer: QuoteWriter,
    dto: QuoteRevisionCommandDto,
  ): Promise<QuoteDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const current = await requireQuote(reader, quoteId);
    const next = current.revise(dto.expectedRevision);
    await persistQuoteUpdate(writer, next, dto.expectedRevision);
    await writer.archiveRevision(current);
    return toQuoteDto(next);
  }

  static async convert(
    quotes: QuoteReader,
    sales: SaleReader,
    writer: SaleWriter,
    idempotency: IdempotencyStore,
    dto: ConvertQuoteDto,
  ): Promise<SaleDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const saleId = requireSaleId(dto.saleId);
    const parts = {
      scope: CONVERT_SCOPE,
      operation: CONVERT_OPERATION,
      key: dto.idempotencyKey ?? "",
    };
    let claimId: string | null = null;
    if (dto.idempotencyKey !== undefined) {
      const claim = await idempotency.claim({
        ...parts,
        fingerprint: sha256Hex(canonicalJson({ quoteId, saleId })),
      });
      if (claim.status === "replayed") {
        const storedSaleId = storedSaleIdOf(claim.result, claim.resultRef);
        const existing = storedSaleId === null ? null : await sales.findById(storedSaleId);
        if (existing === null) {
          throw IdempotencyError.recordIncomplete(CONVERT_OPERATION);
        }
        return toSaleDto(existing);
      }
      claimId = claim.claimId;
    }
    const complete = async (sale: Sale): Promise<SaleDto> => {
      if (claimId !== null) {
        const done = await idempotency.complete({
          ...parts,
          claimId,
          resultRef: sale.id,
          result: { saleId: sale.id },
        });
        if (!done) {
          throw IdempotencyError.recordIncomplete(CONVERT_OPERATION);
        }
      }
      return toSaleDto(sale);
    };

    const quote = await quotes.findById(quoteId);
    if (quote === null) {
      throw QuoteError.notFound(quoteId);
    }
    if (quote.direction !== "sale") {
      throw QuoteError.directionNotConvertible(quote.id, quote.direction);
    }
    if (quote.status !== "accepted") {
      throw QuoteError.invalidState(quote.id, "accepted", quote.status);
    }
    const existing = await sales.findByQuoteId(quote.id);
    if (existing !== null) {
      if (existing.id !== saleId) {
        throw QuoteError.alreadyConverted(quote.id, existing.id);
      }
      return complete(existing);
    }
    const sale = new Sale({
      id: saleId,
      quoteId: quote.id,
      counterparty: quote.counterparty,
      currency: quote.currency,
      pricesIncludeTaxes: quote.pricesIncludeTaxes,
      roundingPolicy: quote.roundingPolicy,
      globalDiscount: quote.globalDiscount,
      lines: quote.lines.map((line) => new SaleLine(line.toInput())),
      status: "draft",
      revision: 1,
    });
    const insertion = await writer.insert(sale);
    if (insertion.status === "inserted") {
      return complete(sale);
    }
    if (insertion.status === "idTaken") {
      throw SaleError.alreadyExists(saleId);
    }
    if (insertion.saleId !== saleId) {
      throw QuoteError.alreadyConverted(quote.id, insertion.saleId);
    }
    const raced = await sales.findByQuoteId(quote.id);
    if (raced === null) {
      throw SaleError.notFound(saleId);
    }
    return complete(raced);
  }
}

function parseQuoteTerms(dto: QuoteDraftDto): QuoteTerms {
  return {
    counterparty: new PartySnapshot(dto.counterparty),
    currency: dto.currency,
    pricesIncludeTaxes: dto.pricesIncludeTaxes ?? false,
    validUntil: dto.validUntil ?? null,
    roundingPolicy: dto.roundingPolicy ?? RoundingPolicy.default(),
    globalDiscount: dto.globalDiscount ?? null,
    lines: dto.lines.map((line) => new QuoteLine(line)),
  };
}

async function requireQuote(reader: QuoteReader, id: string): Promise<Quote> {
  const quote = await reader.findById(id);
  if (quote === null) {
    throw QuoteError.notFound(id);
  }
  return quote;
}

async function persistQuoteUpdate(
  writer: QuoteWriter,
  quote: Quote,
  expectedRevision: number,
): Promise<void> {
  const outcome: RevisionUpdateOutcome = await writer.update(quote, expectedRevision);
  if (outcome === "notFound") {
    throw QuoteError.notFound(quote.id);
  }
  if (outcome === "revisionConflict") {
    throw QuoteError.revisionConflict(quote.id, expectedRevision);
  }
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

function storedSaleIdOf(result: unknown, resultRef: string | null): string | null {
  if (typeof result === "object" && result !== null && "saleId" in result) {
    const candidate = (result as { readonly saleId?: unknown }).saleId;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return resultRef;
}
