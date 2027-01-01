/** Hechos que WorkOrder publica; el productor no conoce a sus consumidores. */
import type { Execution, Handover, MaterialFact, Output, WorkOrder } from "../../domain/index.js";
import type { OutboxMessage, OutboxPayload } from "../shared/index.js";

export const WORKORDER_PRODUCER = "workorder";
export const EXECUTION_RECORDED_TOPIC = "workorder.execution-recorded";
export const MATERIAL_FACT_RECORDED_TOPIC = "workorder.material-fact-recorded";

export const ORDER_CLOSED_TOPIC = "workorder.order-closed";
export const ORDER_HANDED_OVER_TOPIC = "workorder.order-handed-over";
export const OUTPUT_TO_STOCK_TOPIC = "workorder.output-to-stock";

const PAYLOAD_VERSION = 1;

/**
 * El mensaje se identifica por el hecho: publicarlo dos veces falla en el outbox. Las partes van
 * como arreglo JSON porque los ids son opacos y pueden contener cualquier separador.
 */
function message(
  companyId: string,
  topic: string,
  aggregateId: string,
  identity: readonly (string | number)[],
  payload: OutboxPayload,
): OutboxMessage {
  const messageId = JSON.stringify(identity);
  return {
    producer: WORKORDER_PRODUCER,
    messageId,
    topic,
    companyId,
    aggregateId,
    idempotencyKey: messageId,
    payloadVersion: PAYLOAD_VERSION,
    payload: { payloadVersion: PAYLOAD_VERSION, ...payload },
  };
}

/** Datos que Warranty necesita de cada ejecucion, parcial o final. */
export function executionMessage(companyId: string, execution: Execution): OutboxMessage {
  const { id, orderId, lineId, quantity } = execution;
  return message(
    companyId,
    EXECUTION_RECORDED_TOPIC,
    orderId.value,
    ["execution", id.value, "recorded"],
    {
      executionId: id.value,
      workOrderId: orderId.value,
      lineId: lineId.value,
      quantity: quantity.toDecimal(),
      effectiveAt: execution.effectiveAt.toISOString(),
      lineRevision: execution.lineRevision,
      authorizationId: execution.authorizationId,
    },
  );
}

export function materialFactMessage(companyId: string, fact: MaterialFact): OutboxMessage {
  const { id, orderId, lineId, kind, materialRef, unit, quantity } = fact;
  return message(
    companyId,
    MATERIAL_FACT_RECORDED_TOPIC,
    orderId.value,
    ["material-fact", id.value, "recorded"],
    {
      factId: id.value,
      workOrderId: orderId.value,
      lineId: lineId.value,
      kind,
      materialRef,
      unit,
      quantity: quantity.toDecimal(),
      recordedAt: fact.recordedAt.toISOString(),
      ...(fact.reversesFactId === undefined ? {} : { reversesFactId: fact.reversesFactId }),
      ...(fact.origin === undefined ? {} : { origin: fact.origin }),
    },
  );
}

/** El cliente viaja como id opaco; en una orden interna no hay. */
function party(order: WorkOrder): OutboxPayload {
  return order.customer === undefined ? {} : { partyId: order.customer.partyId };
}

/** Un mensaje por cierre: reabrir y volver a cerrar es otro hecho. */
export function orderClosedMessage(companyId: string, order: WorkOrder): OutboxMessage {
  const orderId = order.id.value;
  const closure = order.closures.at(-1);
  return message(
    companyId,
    ORDER_CLOSED_TOPIC,
    orderId,
    ["order", orderId, "closed", order.closures.length],
    {
      workOrderId: orderId,
      number: order.number.value,
      type: order.type,
      ...party(order),
      outcome: order.technicalStatus,
      closedAt: new Date(closure?.at ?? 0).toISOString(),
      ...(closure?.reason === undefined ? {} : { reason: closure.reason }),
      items: order.items.map((item) => ({
        itemId: item.id.value,
        destination: item.destination?.kind,
      })),
      outputs: order.outputs.map((output) => ({
        outputId: output.id.value,
        destination: output.destination?.kind,
        itemIds: output.itemIds.map((id) => id.value),
        replacesItem: output.replacesItem,
      })),
    },
  );
}

export function handoverMessage(
  companyId: string,
  order: WorkOrder,
  handover: Handover,
): OutboxMessage {
  const orderId = order.id.value;
  return message(
    companyId,
    ORDER_HANDED_OVER_TOPIC,
    orderId,
    ["order", orderId, "handover", handover.id],
    {
      workOrderId: orderId,
      handoverId: handover.id,
      ...party(order),
      things: handover.things,
      receivedBy: handover.receivedBy,
      handedOverBy: handover.handedOverBy,
      handedOverAt: new Date(handover.at).toISOString(),
    },
  );
}

export function outputToStockMessage(
  companyId: string,
  order: WorkOrder,
  output: Output,
): OutboxMessage {
  const orderId = order.id.value;
  const outputId = output.id.value;
  return message(
    companyId,
    OUTPUT_TO_STOCK_TOPIC,
    orderId,
    ["output", orderId, outputId, "to-stock"],
    {
      workOrderId: orderId,
      outputId,
      kind: output.kind,
      label: output.label,
      description: output.description,
      identifiers: output.identifiers,
      attributes: output.attributes,
      itemIds: output.itemIds.map((id) => id.value),
      replacesItem: output.replacesItem,
    },
  );
}
