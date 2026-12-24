import { Invoice, InvoiceError, InvoiceLineSource } from "../../domain/index.js";
import type {
  ConsumeSourceRequestDto,
  CreateInvoiceDraftDto,
  InvoiceDto,
  InvoiceLineSourceDto,
  IssueInvoiceOptionsDto,
  UpdateInvoiceDraftDto,
} from "./dto.js";
import { buildInvoiceTerms, consumeSourceCapacity } from "./invoice-draft-builder.js";
import { issueInvoice } from "./invoice-issuance.js";
import { toInvoiceDto, toLineSourceDto } from "./mappers.js";
import type {
  DocumentSeriesReader,
  InvoiceIssuanceContext,
  InvoiceReader,
  InvoiceWriter,
  SourceUsageStore,
} from "./ports.js";
import type { PurchaseReader } from "../purchases/index.js";
import type { SaleReader } from "../sales/index.js";

/** Comandos CQRS de borradores de factura y de consumo de cupo de lineas origen. */
export class InvoiceCommands {
  private constructor() {}

  static async createDraft(
    writer: InvoiceWriter,
    sales: SaleReader,
    purchases: PurchaseReader,
    series: DocumentSeriesReader,
    usage: SourceUsageStore,
    dto: CreateInvoiceDraftDto,
  ): Promise<InvoiceDto> {
    if (dto.direction !== "sale" && dto.direction !== "purchase") {
      throw InvoiceError.invalidDirection();
    }
    const terms = await buildInvoiceTerms(dto, dto.direction, {
      sales,
      purchases,
      series,
      usage,
    });
    const invoice = new Invoice({
      id: dto.id,
      direction: dto.direction,
      status: "draft",
      revision: 1,
      ...terms,
    });
    const insertion = await writer.insert(invoice);
    if (insertion.status === "idTaken") {
      throw InvoiceError.alreadyExists(invoice.id);
    }
    if (insertion.status === "duplicateSupplierVoucher") {
      throw duplicateVoucherError(invoice);
    }
    return toInvoiceDto(invoice);
  }

  static async updateDraft(
    reader: InvoiceReader,
    writer: InvoiceWriter,
    sales: SaleReader,
    purchases: PurchaseReader,
    series: DocumentSeriesReader,
    usage: SourceUsageStore,
    dto: UpdateInvoiceDraftDto,
  ): Promise<InvoiceDto> {
    const invoiceId = requireInvoiceId(dto.invoiceId);
    const current = await reader.findById(invoiceId);
    if (current === null) {
      throw InvoiceError.notFound(invoiceId);
    }
    if (dto.direction !== undefined) {
      if (dto.direction !== "sale" && dto.direction !== "purchase") {
        throw InvoiceError.invalidDirection();
      }
      if (dto.direction !== current.direction) {
        throw InvoiceError.sourceDirectionMismatch(
          `invoice ${current.id} direction cannot change from ${current.direction}`,
        );
      }
    }
    const terms = await buildInvoiceTerms(dto, current.direction, {
      sales,
      purchases,
      series,
      usage,
    });
    const next = current.update(dto.expectedRevision, terms);
    const outcome = await writer.update(next, dto.expectedRevision);
    if (outcome === "notFound") {
      throw InvoiceError.notFound(current.id);
    }
    if (outcome === "revisionConflict") {
      throw InvoiceError.revisionConflict(current.id, dto.expectedRevision);
    }
    if (outcome === "duplicateSupplierVoucher") {
      throw duplicateVoucherError(next);
    }
    if (outcome === "alreadyIssued") {
      throw InvoiceError.alreadyIssued(next.id);
    }
    return toInvoiceDto(next);
  }

  static async issueInvoice(
    context: InvoiceIssuanceContext,
    invoiceId: string,
    options: IssueInvoiceOptionsDto,
  ): Promise<InvoiceDto> {
    return issueInvoice(context, invoiceId, options);
  }

  static async consumeSourceCapacity(
    sales: SaleReader,
    purchases: PurchaseReader,
    usage: SourceUsageStore,
    requests: readonly ConsumeSourceRequestDto[],
  ): Promise<readonly InvoiceLineSourceDto[]> {
    const allocations = await consumeSourceCapacity({ sales, purchases, usage }, requests);
    return Object.freeze(
      allocations.map((allocation) => toLineSourceDto(new InvoiceLineSource(allocation))),
    );
  }
}

function duplicateVoucherError(invoice: Invoice): InvoiceError {
  const identity = invoice.supplierVoucherIdentity();
  if (identity === null) {
    return InvoiceError.invalidSupplierVoucher("duplicate supplier voucher without identity");
  }
  return InvoiceError.duplicateSupplierVoucher(identity);
}

function requireInvoiceId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw InvoiceError.invalidId();
  }
  return value.trim();
}
