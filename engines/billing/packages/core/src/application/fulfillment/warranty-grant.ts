import { Decimal } from "@pazos-dev/money";

import type { WarrantyPolicySnapshot } from "../../domain/shared/index.js";
import { FulfillmentError } from "../../domain/fulfillment/index.js";
import type { OutboxMessageRequest } from "../shared/outbox/index.js";
import type { ResolvedDeliveryLine } from "./ports.js";

export const WARRANTY_GRANT_REQUESTED_TOPIC = "billing.warranty-grant-requested";

export type WarrantyEventKind =
  "product-delivery" | "service-delivery" | "goods-receipt" | "customer-return" | "supplier-return";

export type WarrantyFactKey = "deliveryId" | "receiptId" | "returnId";

export interface LineUnitValidation {
  readonly sourceId: string;
  readonly sourceLineId: string;
  readonly quantity: Decimal;
  readonly unitIds: readonly string[] | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
}

export interface WarrantyGrantContext {
  readonly eventKind: WarrantyEventKind;
  readonly factId: string;
  readonly factKey: WarrantyFactKey;
  readonly sourceDocumentId: string;
  readonly sourceLineId: string;
  readonly partyId: string;
  readonly sellableId: string | null;
  readonly quantity: Decimal;
  readonly unitIds: readonly string[] | null;
  readonly warrantyPolicy: WarrantyPolicySnapshot | null;
  readonly occurredAt: Date | null;
}

/** Valida que unitIds corresponda a la politica de la linea origen y a la cantidad del hecho. */
export function resolveLineUnits(input: LineUnitValidation): readonly string[] | null {
  const tracking = input.warrantyPolicy?.tracking ?? null;
  if (tracking === "unit") {
    if (input.unitIds === null) {
      throw FulfillmentError.unitIdsRequired(input.sourceId, input.sourceLineId);
    }
    const expected = input.quantity;
    if (expected.compare(Decimal.fromDecimal(String(input.unitIds.length))) !== 0) {
      throw FulfillmentError.unitIdsQuantityMismatch(
        input.sourceId,
        input.sourceLineId,
        expected.toDecimal(),
        input.unitIds.length,
      );
    }
    return input.unitIds;
  }
  if (input.unitIds !== null) {
    throw FulfillmentError.unitIdsNotAllowed(input.sourceId, input.sourceLineId);
  }
  return null;
}

/** Construye las solicitudes durables de garantia de un hecho, por cantidad o una por unidad. */
export function buildWarrantyGrantMessages(
  context: WarrantyGrantContext,
): readonly OutboxMessageRequest[] {
  if (context.warrantyPolicy === null) return [];
  const policy = context.warrantyPolicy;
  const makeMessage = (quantity: string, unitId: string | undefined): OutboxMessageRequest => {
    const suffix = unitId === undefined ? "" : `:${unitId}`;
    const key = `warranty:${context.eventKind}:${context.factId}:${context.sourceLineId}${suffix}`;
    return {
      id: `warranty-grant-requested:${context.eventKind}:${context.factId}:${context.sourceLineId}${suffix}`,
      topic: WARRANTY_GRANT_REQUESTED_TOPIC,
      aggregateId: context.factId,
      idempotencyKey: key,
      payload: {
        payloadVersion: 1,
        eventKind: context.eventKind,
        sourceDocumentId: context.sourceDocumentId,
        sourceLineId: context.sourceLineId,
        partyId: context.partyId,
        sellableId: context.sellableId,
        quantity,
        ...(unitId === undefined ? {} : { unitIds: [unitId] }),
        warrantyPolicy: policy,
        occurredAt: context.occurredAt === null ? null : context.occurredAt.toISOString(),
        [context.factKey]: context.factId,
      },
    };
  };
  if (policy.tracking === "unit") {
    const unitIds = context.unitIds;
    if (unitIds === null) {
      throw new Error("invariant: unit tracked warranty line needs unitIds");
    }
    const one = Decimal.fromDecimal("1").toDecimal();
    return Object.freeze(unitIds.map((unitId) => makeMessage(one, unitId)));
  }
  return Object.freeze([makeMessage(context.quantity.toDecimal(), undefined)]);
}

export function buildDeliveryWarrantyMessages(
  sourceDocumentId: string,
  deliveryId: string,
  occurredAt: Date | null,
  lines: readonly ResolvedDeliveryLine[],
): readonly OutboxMessageRequest[] {
  return lines.flatMap((line) => {
    if (line.warrantyPolicy === null) return [];
    return buildWarrantyGrantMessages({
      eventKind: line.kind === "product" ? "product-delivery" : "service-delivery",
      factId: deliveryId,
      factKey: "deliveryId",
      sourceDocumentId,
      sourceLineId: line.saleLineId,
      partyId: line.partyId,
      sellableId: line.sellableId,
      quantity: line.quantity,
      unitIds: line.unitIds,
      warrantyPolicy: line.warrantyPolicy,
      occurredAt,
    });
  });
}
