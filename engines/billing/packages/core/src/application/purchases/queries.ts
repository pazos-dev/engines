import { PurchaseError } from "../../domain/purchases/index.js";
import type { PurchaseStatus } from "../../domain/purchases/index.js";
import { PaginationRules } from "../shared/pagination/rules.js";
import type { KeysetPage } from "../shared/pagination/page.js";
import type { ListPurchasesQuery, PurchaseDto } from "./dto.js";
import { toPurchaseDto } from "./mappers.js";
import type { PurchaseFilter, PurchaseReader } from "./ports.js";

const PURCHASE_STATUSES: readonly PurchaseStatus[] = ["draft", "confirmed", "closed", "cancelled"];

/** Consultas CQRS independientes y keyset sobre compras. */
export class PurchaseQueries {
  private constructor() {}

  static async get(reader: PurchaseReader, id: string): Promise<PurchaseDto | null> {
    const purchaseId = requirePurchaseId(id);
    const purchase = await reader.findById(purchaseId);
    return purchase === null ? null : toPurchaseDto(purchase);
  }

  static async list(
    reader: PurchaseReader,
    query: ListPurchasesQuery,
  ): Promise<KeysetPage<PurchaseDto>> {
    const limit = PaginationRules.limit(query.limit);
    const after = PaginationRules.cursor(query.after);
    const filter = purchaseFilter(query);
    const found = await reader.list(filter, after, limit + 1);
    const hasMore = found.length > limit;
    const visible = hasMore ? found.slice(0, limit) : found;
    const last = visible[visible.length - 1];
    return Object.freeze({
      items: Object.freeze(visible.map(toPurchaseDto)),
      nextCursor: hasMore && last !== undefined ? last.id : null,
    });
  }
}

function purchaseFilter(query: ListPurchasesQuery): PurchaseFilter {
  if (query.status !== undefined && !PURCHASE_STATUSES.includes(query.status)) {
    throw PurchaseError.invalidFilter(`unsupported status ${String(query.status)}`);
  }
  const partyId = optionalPartyId(query.partyId);
  return {
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(partyId === null ? {} : { partyId }),
  };
}

function optionalPartyId(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidFilter("partyId must be a non-empty string when present");
  }
  return value.trim();
}

function requirePurchaseId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidId();
  }
  return value.trim();
}
