import { FulfillmentError } from "../../domain/fulfillment/index.js";
import { FulfillmentRules } from "../../domain/fulfillment/rules.js";
import { toSaleDto } from "../sales/mappers.js";
import { canonicalJson, sha256Hex } from "../shared/idempotency/fingerprint.js";
import { IdempotencyError } from "../shared/errors/idempotency-error.js";
import type { IdempotencyClaimResult } from "../shared/idempotency/index.js";
import { toDeliveryDto } from "./mappers.js";
import { registerDelivery } from "./delivery-registration.js";
import type { ConfirmCounterSaleDto, CounterSaleDto, DeliveryDto } from "./dto.js";
import type { FulfillmentContext } from "./ports.js";
import { confirmSaleWithStock, requireSaleId, stockLinesOf } from "./sale-stock.js";

const COUNTER_SCOPE = "fulfillment";
const COUNTER_OPERATION = "confirm-counter-sale";

/** Coordina confirmacion, reserva, entrega total y consumo en una sola unidad de trabajo. */
export async function confirmCounterSale(
  context: FulfillmentContext,
  dto: ConfirmCounterSaleDto,
): Promise<CounterSaleDto> {
  const saleId = requireSaleId(dto.saleId);
  const idempotencyKey = requireIdempotencyKey(dto.idempotencyKey);
  const policy = FulfillmentRules.stockPolicy(dto.stockPolicy);
  const expiresAt = FulfillmentRules.expiresAt(dto.expiresAt);
  const occurredAt = FulfillmentRules.occurredAt(dto.occurredAt);
  const deliveryId =
    dto.deliveryId === undefined
      ? `${saleId}#counter`
      : FulfillmentRules.text(dto.deliveryId, FulfillmentError.invalidDeliveryId);
  const parts = { scope: COUNTER_SCOPE, operation: COUNTER_OPERATION, key: idempotencyKey };
  const fingerprint = sha256Hex(
    canonicalJson({
      saleId,
      expectedRevision: dto.expectedRevision,
      stockPolicy: policy,
      deliveryId,
      expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
      occurredAt: occurredAt === null ? null : occurredAt.toISOString(),
    }),
  );
  const claim = await context.idempotency.claim({ ...parts, fingerprint });
  if (claim.status === "replayed") {
    return replayCounterSale(context, claim);
  }
  const confirmed = await confirmSaleWithStock(
    {
      sales: context.sales,
      saleWriter: context.saleWriter,
      roundingPolicies: context.roundingPolicies,
      stock: context.stock,
    },
    {
      saleId,
      expectedRevision: dto.expectedRevision,
      stockPolicy: policy,
      ...(expiresAt === null ? {} : { expiresAt }),
    },
  );
  const stockLines = stockLinesOf(confirmed);
  let delivery: DeliveryDto | null = null;
  if (stockLines.length > 0) {
    delivery = await registerDelivery(context, saleId, {
      id: deliveryId,
      ...(occurredAt === null ? {} : { occurredAt }),
      lines: stockLines.map((line) => ({
        saleLineId: line.lineId,
        quantity: line.quantity,
        warehouseId: line.warehouseId,
        ...(line.lotIds !== null && line.lotIds.length === 1
          ? { lots: [{ lotId: line.lotIds[0] ?? "", quantity: line.quantity }] }
          : {}),
      })),
    });
  }
  const done = await context.idempotency.complete({
    ...parts,
    claimId: claim.claimId,
    resultRef: delivery === null ? saleId : delivery.id,
    result: { saleId, deliveryId: delivery === null ? null : delivery.id },
  });
  if (!done) {
    throw IdempotencyError.recordIncomplete(COUNTER_OPERATION);
  }
  return Object.freeze({ sale: toSaleDto(confirmed), delivery });
}

async function replayCounterSale(
  context: FulfillmentContext,
  claim: Extract<IdempotencyClaimResult, { status: "replayed" }>,
): Promise<CounterSaleDto> {
  const stored = storedCounterResult(claim.result, claim.resultRef);
  if (stored === null) {
    throw IdempotencyError.recordIncomplete(COUNTER_OPERATION);
  }
  const sale = await context.sales.findById(stored.saleId);
  if (sale === null) {
    throw IdempotencyError.recordIncomplete(COUNTER_OPERATION);
  }
  if (stored.deliveryId === null) {
    return Object.freeze({ sale: toSaleDto(sale), delivery: null });
  }
  const delivery = await context.deliveries.findById(stored.deliveryId);
  if (delivery === null) {
    throw IdempotencyError.recordIncomplete(COUNTER_OPERATION);
  }
  return Object.freeze({ sale: toSaleDto(sale), delivery: toDeliveryDto(delivery) });
}

function storedCounterResult(
  result: unknown,
  resultRef: string | null,
): { readonly saleId: string; readonly deliveryId: string | null } | null {
  if (typeof result !== "object" || result === null) {
    return typeof resultRef === "string" && resultRef !== ""
      ? { saleId: resultRef, deliveryId: null }
      : null;
  }
  const record = result as { readonly saleId?: unknown; readonly deliveryId?: unknown };
  if (typeof record.saleId !== "string" || record.saleId.trim() === "") return null;
  if (record.deliveryId === null) return { saleId: record.saleId, deliveryId: null };
  if (typeof record.deliveryId === "string" && record.deliveryId.trim() !== "") {
    return { saleId: record.saleId, deliveryId: record.deliveryId };
  }
  return null;
}

function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw FulfillmentError.invalidIdempotencyKey();
  }
  return value;
}
