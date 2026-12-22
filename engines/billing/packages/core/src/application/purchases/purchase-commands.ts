import { RoundingPolicy } from "../../domain/calculation/index.js";
import { Purchase, PurchaseError, PurchaseLine } from "../../domain/purchases/index.js";
import type { PurchaseTerms } from "../../domain/purchases/index.js";
import { PartySnapshot, QuoteError } from "../../domain/sales/index.js";
import type { QuoteReader, RevisionUpdateOutcome } from "../sales/index.js";
import type { RoundingPolicyStore } from "../invoicing/index.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import type { IdempotencyStore } from "../shared/idempotency/index.js";
import { IdempotencyError } from "../shared/index.js";
import type {
  ConvertPurchaseQuoteDto,
  CreatePurchaseDto,
  PurchaseDraftDto,
  PurchaseDto,
  PurchaseRevisionCommandDto,
  UpdatePurchaseDto,
} from "./dto.js";
import { toPurchaseDto } from "./mappers.js";
import type { PurchaseReader, PurchaseWriter } from "./ports.js";

const CONVERT_SCOPE = "purchases";
const CONVERT_OPERATION = "convert-quote";

/** Comandos CQRS explicitos de la compra independiente y de su conversion desde presupuesto. */
export class PurchaseCommands {
  private constructor() {}

  static async create(writer: PurchaseWriter, dto: CreatePurchaseDto): Promise<PurchaseDto> {
    const purchase = new Purchase({
      id: dto.id,
      quoteId: null,
      ...parsePurchaseTerms(dto),
      status: "draft",
      revision: 1,
    });
    const insertion = await writer.insert(purchase);
    if (insertion.status !== "inserted") {
      throw PurchaseError.alreadyExists(purchase.id);
    }
    return toPurchaseDto(purchase);
  }

  static async update(
    reader: PurchaseReader,
    writer: PurchaseWriter,
    dto: UpdatePurchaseDto,
  ): Promise<PurchaseDto> {
    const purchaseId = requirePurchaseId(dto.purchaseId);
    const terms = parsePurchaseTerms(dto);
    const current = await requirePurchase(reader, purchaseId);
    const next = current.update(dto.expectedRevision, terms);
    await persistPurchaseUpdate(writer, next, dto.expectedRevision);
    return toPurchaseDto(next);
  }

  static async confirm(
    reader: PurchaseReader,
    writer: PurchaseWriter,
    roundingPolicies: RoundingPolicyStore | null,
    dto: PurchaseRevisionCommandDto,
  ): Promise<PurchaseDto> {
    const purchaseId = requirePurchaseId(dto.purchaseId);
    const current = await requirePurchase(reader, purchaseId);
    // Una compra convertida conserva la politica congelada del presupuesto aceptado.
    const policy =
      current.quoteId !== null
        ? current.roundingPolicy
        : ((roundingPolicies === null ? null : await roundingPolicies.find("purchase"))?.policy ??
          RoundingPolicy.default());
    const next = current.confirm(dto.expectedRevision, policy);
    await persistPurchaseUpdate(writer, next, dto.expectedRevision);
    return toPurchaseDto(next);
  }

  static async close(
    reader: PurchaseReader,
    writer: PurchaseWriter,
    dto: PurchaseRevisionCommandDto,
  ): Promise<PurchaseDto> {
    const purchaseId = requirePurchaseId(dto.purchaseId);
    const current = await requirePurchase(reader, purchaseId);
    const next = current.close(dto.expectedRevision);
    await persistPurchaseUpdate(writer, next, dto.expectedRevision);
    return toPurchaseDto(next);
  }

  static async cancel(
    reader: PurchaseReader,
    writer: PurchaseWriter,
    dto: PurchaseRevisionCommandDto,
  ): Promise<PurchaseDto> {
    const purchaseId = requirePurchaseId(dto.purchaseId);
    const current = await requirePurchase(reader, purchaseId);
    const next = current.cancel(dto.expectedRevision);
    await persistPurchaseUpdate(writer, next, dto.expectedRevision);
    return toPurchaseDto(next);
  }

  static async convertQuote(
    quotes: QuoteReader,
    purchases: PurchaseReader,
    writer: PurchaseWriter,
    idempotency: IdempotencyStore,
    dto: ConvertPurchaseQuoteDto,
  ): Promise<PurchaseDto> {
    const quoteId = requireQuoteId(dto.quoteId);
    const purchaseId = requirePurchaseId(dto.purchaseId);
    const parts = {
      scope: CONVERT_SCOPE,
      operation: CONVERT_OPERATION,
      key: dto.idempotencyKey ?? "",
    };
    let claimId: string | null = null;
    if (dto.idempotencyKey !== undefined) {
      const claim = await idempotency.claim({
        ...parts,
        fingerprint: sha256Hex(canonicalJson({ quoteId, purchaseId })),
      });
      if (claim.status === "replayed") {
        const storedId = storedPurchaseIdOf(claim.result, claim.resultRef);
        const existing = storedId === null ? null : await purchases.findById(storedId);
        if (existing === null) {
          throw IdempotencyError.recordIncomplete(CONVERT_OPERATION);
        }
        return toPurchaseDto(existing);
      }
      claimId = claim.claimId;
    }
    const complete = async (purchase: Purchase): Promise<PurchaseDto> => {
      if (claimId !== null) {
        const done = await idempotency.complete({
          ...parts,
          claimId,
          resultRef: purchase.id,
          result: { purchaseId: purchase.id },
        });
        if (!done) {
          throw IdempotencyError.recordIncomplete(CONVERT_OPERATION);
        }
      }
      return toPurchaseDto(purchase);
    };

    const quote = await quotes.findById(quoteId);
    if (quote === null) {
      throw QuoteError.notFound(quoteId);
    }
    if (quote.direction !== "purchase") {
      throw QuoteError.directionNotConvertibleToPurchase(quote.id, quote.direction);
    }
    if (quote.status !== "accepted") {
      throw QuoteError.invalidState(quote.id, "accepted", quote.status);
    }
    const existing = await purchases.findByQuoteId(quote.id);
    if (existing !== null) {
      if (existing.id !== purchaseId) {
        throw QuoteError.alreadyConvertedToPurchase(quote.id, existing.id);
      }
      return complete(existing);
    }
    const purchase = new Purchase({
      id: purchaseId,
      quoteId: quote.id,
      counterparty: quote.counterparty,
      currency: quote.currency,
      pricesIncludeTaxes: quote.pricesIncludeTaxes,
      roundingPolicy: quote.roundingPolicy,
      globalDiscount: quote.globalDiscount,
      costComponents: [],
      lines: quote.lines.map((line) => new PurchaseLine(line.toInput())),
      status: "draft",
      revision: 1,
    });
    const insertion = await writer.insert(purchase);
    if (insertion.status === "inserted") {
      return complete(purchase);
    }
    if (insertion.status === "idTaken") {
      throw PurchaseError.alreadyExists(purchaseId);
    }
    if (insertion.purchaseId !== purchaseId) {
      throw QuoteError.alreadyConvertedToPurchase(quote.id, insertion.purchaseId);
    }
    const raced = await purchases.findByQuoteId(quote.id);
    if (raced === null) {
      throw PurchaseError.notFound(purchaseId);
    }
    return complete(raced);
  }
}

function parsePurchaseTerms(dto: PurchaseDraftDto): PurchaseTerms {
  return {
    counterparty: new PartySnapshot(dto.counterparty),
    currency: dto.currency,
    pricesIncludeTaxes: dto.pricesIncludeTaxes ?? false,
    roundingPolicy: dto.roundingPolicy ?? RoundingPolicy.default(),
    globalDiscount: dto.globalDiscount ?? null,
    costComponents: dto.costComponents ?? [],
    lines: dto.lines.map((line) => new PurchaseLine(line)),
  };
}

async function requirePurchase(reader: PurchaseReader, id: string): Promise<Purchase> {
  const purchase = await reader.findById(id);
  if (purchase === null) {
    throw PurchaseError.notFound(id);
  }
  return purchase;
}

async function persistPurchaseUpdate(
  writer: PurchaseWriter,
  purchase: Purchase,
  expectedRevision: number,
): Promise<void> {
  const outcome: RevisionUpdateOutcome = await writer.update(purchase, expectedRevision);
  if (outcome === "notFound") {
    throw PurchaseError.notFound(purchase.id);
  }
  if (outcome === "revisionConflict") {
    throw PurchaseError.revisionConflict(purchase.id, expectedRevision);
  }
}

function requirePurchaseId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw PurchaseError.invalidId();
  }
  return value.trim();
}

function requireQuoteId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw QuoteError.invalidId();
  }
  return value.trim();
}

function storedPurchaseIdOf(result: unknown, resultRef: string | null): string | null {
  if (typeof result === "object" && result !== null && "purchaseId" in result) {
    const candidate = (result as { readonly purchaseId?: unknown }).purchaseId;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return resultRef;
}
