/** Hechos que WorkOrder publica; el productor no conoce a sus consumidores. */
import type { Execution, MaterialFact } from "../../domain/index.js";
import type { OutboxMessage, OutboxPayload } from "../shared/index.js";

export const WORKORDER_PRODUCER = "workorder";
export const EXECUTION_RECORDED_TOPIC = "workorder.execution-recorded";
export const MATERIAL_FACT_RECORDED_TOPIC = "workorder.material-fact-recorded";

const PAYLOAD_VERSION = 1;

/** El mensaje se identifica por el hecho: publicarlo dos veces falla en el outbox. */
function message(
  companyId: string,
  topic: string,
  aggregateId: string,
  messageId: string,
  payload: OutboxPayload,
): OutboxMessage {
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
    `execution:${id.value}:recorded`,
    {
      executionId: id.value,
      workOrderId: orderId.value,
      lineId: lineId.value,
      quantity: quantity.toDecimal(),
      effectiveAt: execution.effectiveAt.toISOString(),
    },
  );
}

export function materialFactMessage(companyId: string, fact: MaterialFact): OutboxMessage {
  const { id, orderId, lineId, kind, materialRef, unit, quantity } = fact;
  return message(
    companyId,
    MATERIAL_FACT_RECORDED_TOPIC,
    orderId.value,
    `material-fact:${id.value}:recorded`,
    {
      factId: id.value,
      workOrderId: orderId.value,
      lineId: lineId.value,
      kind,
      materialRef,
      unit,
      quantity: quantity.toDecimal(),
      recordedAt: fact.recordedAt.toISOString(),
    },
  );
}
