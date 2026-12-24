import { RoundingPolicy } from "../../domain/calculation/index.js";
import { PartySnapshot, Sale, SaleError, SaleLine } from "../../domain/sales/index.js";
import type { SaleTerms } from "../../domain/sales/index.js";
import type { SaleConfirmationOptions } from "../fulfillment/index.js";
import { confirmSaleWithStock } from "../fulfillment/sale-stock.js";
import type { RoundingPolicyStore } from "../invoicing/index.js";
import type {
  CreateSaleDto,
  SaleDraftDto,
  SaleDto,
  SaleRevisionCommandDto,
  UpdateSaleDto,
} from "./dto.js";
import { toSaleDto } from "./mappers.js";
import type { RevisionUpdateOutcome, SaleReader, SaleWriter } from "./ports.js";

/** Comandos CQRS explicitos de la venta independiente y de su venta directa. */
export class SaleCommands {
  private constructor() {}

  static async create(writer: SaleWriter, dto: CreateSaleDto): Promise<SaleDto> {
    const sale = new Sale({
      id: dto.id,
      quoteId: null,
      ...parseSaleTerms(dto),
      status: "draft",
      revision: 1,
    });
    const insertion = await writer.insert(sale);
    if (insertion.status !== "inserted") {
      throw SaleError.alreadyExists(sale.id);
    }
    return toSaleDto(sale);
  }

  static async update(
    reader: SaleReader,
    writer: SaleWriter,
    dto: UpdateSaleDto,
  ): Promise<SaleDto> {
    const saleId = requireSaleId(dto.saleId);
    const terms = parseSaleTerms(dto);
    const current = await requireSale(reader, saleId);
    const next = current.update(dto.expectedRevision, terms);
    await persistSaleUpdate(writer, next, dto.expectedRevision);
    return toSaleDto(next);
  }

  static async confirm(
    reader: SaleReader,
    writer: SaleWriter,
    roundingPolicies: RoundingPolicyStore | null,
    dto: SaleRevisionCommandDto,
    options: SaleConfirmationOptions = {},
  ): Promise<SaleDto> {
    const confirmed = await confirmSaleWithStock(
      {
        sales: reader,
        saleWriter: writer,
        roundingPolicies,
        stock: options.stock ?? null,
      },
      {
        saleId: dto.saleId,
        expectedRevision: dto.expectedRevision,
        ...(options.stockPolicy === undefined ? {} : { stockPolicy: options.stockPolicy }),
        ...(options.expiresAt === undefined ? {} : { expiresAt: options.expiresAt }),
      },
    );
    return toSaleDto(confirmed);
  }

  static async close(
    reader: SaleReader,
    writer: SaleWriter,
    dto: SaleRevisionCommandDto,
  ): Promise<SaleDto> {
    const saleId = requireSaleId(dto.saleId);
    const current = await requireSale(reader, saleId);
    const next = current.close(dto.expectedRevision);
    await persistSaleUpdate(writer, next, dto.expectedRevision);
    return toSaleDto(next);
  }

  static async cancel(
    reader: SaleReader,
    writer: SaleWriter,
    dto: SaleRevisionCommandDto,
  ): Promise<SaleDto> {
    const saleId = requireSaleId(dto.saleId);
    const current = await requireSale(reader, saleId);
    const next = current.cancel(dto.expectedRevision);
    await persistSaleUpdate(writer, next, dto.expectedRevision);
    return toSaleDto(next);
  }
}

function parseSaleTerms(dto: SaleDraftDto): SaleTerms {
  return {
    counterparty: new PartySnapshot(dto.counterparty),
    currency: dto.currency,
    pricesIncludeTaxes: dto.pricesIncludeTaxes ?? false,
    roundingPolicy: dto.roundingPolicy ?? RoundingPolicy.default(),
    globalDiscount: dto.globalDiscount ?? null,
    lines: dto.lines.map((line) => new SaleLine(line)),
  };
}

async function requireSale(reader: SaleReader, id: string): Promise<Sale> {
  const sale = await reader.findById(id);
  if (sale === null) {
    throw SaleError.notFound(id);
  }
  return sale;
}

async function persistSaleUpdate(
  writer: SaleWriter,
  sale: Sale,
  expectedRevision: number,
): Promise<void> {
  const outcome: RevisionUpdateOutcome = await writer.update(sale, expectedRevision);
  if (outcome === "notFound") {
    throw SaleError.notFound(sale.id);
  }
  if (outcome === "revisionConflict") {
    throw SaleError.revisionConflict(sale.id, expectedRevision);
  }
}

function requireSaleId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw SaleError.invalidId();
  }
  return value.trim();
}
