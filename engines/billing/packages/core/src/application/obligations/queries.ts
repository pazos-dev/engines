import { ObligationError } from "../../domain/index.js";
import type { ObligationDirection } from "../../domain/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { ListObligationsQuery, PaymentObligationDto } from "./dto.js";
import { toPaymentObligationDto } from "./mappers.js";
import type { ObligationFilter, ObligationReader } from "./ports.js";

/** Consultas CQRS de obligaciones por factura y listado keyset por empresa. */
export class ObligationQueries {
  private constructor() {}

  static async listByInvoice(
    reader: ObligationReader,
    invoiceId: string,
  ): Promise<readonly PaymentObligationDto[]> {
    const id = requireInvoiceId(invoiceId);
    const obligations = await reader.findByInvoiceId(id);
    return Object.freeze(obligations.map(toPaymentObligationDto));
  }

  static async list(
    reader: ObligationReader,
    query: ListObligationsQuery,
  ): Promise<KeysetPage<PaymentObligationDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = obligationFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toPaymentObligationDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }
}

function obligationFilter(query: ListObligationsQuery): ObligationFilter {
  const invoiceId = query.invoiceId === undefined ? null : requireInvoiceId(query.invoiceId);
  const direction = query.direction;
  if (direction !== undefined && direction !== "receivable" && direction !== "payable") {
    throw ObligationError.invalidDirection(direction);
  }
  return {
    ...(invoiceId === null ? {} : { invoiceId }),
    ...(direction === undefined ? {} : { direction: direction as ObligationDirection }),
  };
}

function requireInvoiceId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw ObligationError.invalidInvoiceId();
  }
  return value.trim();
}
