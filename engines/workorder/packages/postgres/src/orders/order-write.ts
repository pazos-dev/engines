/**
 * Guarda las partes de la orden. El dominio nunca quita ninguna, asi que alcanza con insertar o
 * actualizar; entregas, reingresos y reprogramaciones, que no cambian, solo se agregan.
 */
import { WorkOrderApplicationError } from "@pazos-dev/workorder-core";
import type { MaterialFact, WorkOrder } from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { encodeInstant, encodeJson } from "./values.js";

type Row = Readonly<Record<string, unknown>>;

async function upsert(
  session: PgSession,
  table: string,
  keys: readonly string[],
  rows: readonly Row[],
  { appendOnly = false } = {},
): Promise<void> {
  const [first] = rows;
  if (first === undefined) return;
  const columns = Object.keys(first);
  const conflict = ["company_id", "order_id", ...keys];
  const changes = columns
    .filter((column) => !conflict.includes(column))
    .map((column) => `${column} = excluded.${column}`);
  // `jsonb_populate_recordset` convierte cada campo al tipo de su columna.
  await session.query(
    `insert into workorder.${table} (${columns.join(", ")})
     select ${columns.join(", ")} from jsonb_populate_recordset(null::workorder.${table}, $1::jsonb)
     on conflict (${conflict.join(", ")})
     do ${appendOnly ? "nothing" : `update set ${changes.join(", ")}`}`,
    [JSON.stringify(rows)],
  );
}

/** El indice unico de 0008 decide, tambien bajo concurrencia, quien recibe una salida (S34). */
async function claimingOrigins(write: Promise<void>): Promise<void> {
  try {
    await write;
  } catch (error) {
    const { code, constraint } = error as { code?: string; constraint?: string };
    if (code === "23505" && constraint === "order_items_origin_unique") {
      throw WorkOrderApplicationError.originAlreadyUsed();
    }
    throw error;
  }
}

const optionalInstant = (value: number | undefined) =>
  value === undefined ? null : encodeInstant(value);

const quantity = <T extends { readonly quantity: { toDecimal(): string } }>(entry: T) => ({
  ...entry,
  quantity: entry.quantity.toDecimal(),
});

const storedFact = (fact: MaterialFact) => ({
  id: fact.id.value,
  orderId: fact.orderId.value,
  lineId: fact.lineId.value,
  kind: fact.kind,
  materialRef: fact.materialRef,
  quantity: fact.quantity.toDecimal(),
  unit: fact.unit,
  actorId: fact.actorId,
  origin: fact.origin,
  reversesFactId: fact.reversesFactId,
  // Milisegundos, como los demas instantes guardados dentro de JSON.
  recordedAt: fact.recordedAt.getTime(),
});

export async function writeParts(
  session: PgSession,
  companyId: string,
  order: WorkOrder,
): Promise<void> {
  const owner = { company_id: companyId, order_id: order.id.value };
  // Las salidas van primero: las entradas de otra orden referencian estas filas.
  await upsert(
    session,
    "order_outputs",
    ["id"],
    order.outputs.map((output, index) => ({
      ...owner,
      id: output.id.value,
      position: index + 1,
      kind: output.kind,
      label: output.label,
      description: output.description,
      identifiers: output.identifiers,
      attributes: output.attributes,
      item_ids: output.itemIds.map((id) => id.value),
      replaces_item: output.replacesItem,
      planned_destination: output.plannedDestination,
      destination: output.destination ?? null,
      stocked: output.stocked,
    })),
  );
  await claimingOrigins(
    upsert(
      session,
      "order_items",
      ["id"],
      order.items.map((item, index) => ({
        ...owner,
        id: item.id.value,
        position: index + 1,
        kind: item.kind,
        label: item.label,
        identifiers: item.identifiers,
        attributes: item.attributes,
        origin_order_id: item.origin?.orderId ?? null,
        origin_output_id: item.origin?.outputId ?? null,
        planned_destination: item.plannedDestination,
        destination: item.destination ?? null,
        stocked: item.stocked,
      })),
    ),
  );
  await upsert(
    session,
    "order_lines",
    ["id"],
    order.lines.map((line, index) => ({
      ...owner,
      id: line.id.value,
      position: index + 1,
      description: line.description,
      quantity: line.quantity.toDecimal(),
      service: line.service ?? null,
      item_ids: line.itemIds.map((id) => id.value),
      steps: line.steps,
      assignees: line.assignees,
      materials: line.materials.map(quantity),
      status: line.status,
      revision: line.revision,
      reason: line.reason ?? null,
      held_from: line.heldFrom ?? null,
      holds: line.holds,
      executed_quantity: line.executedQuantity.toDecimal(),
      consumption: line.consumption.map(quantity),
      unpublished_facts: line.unpublishedFacts.map(storedFact),
      template_id: line.template?.templateId ?? null,
      template_version: line.template?.version ?? null,
      estimated_minutes: line.estimatedMinutes ?? null,
    })),
  );
  await upsert(
    session,
    "order_closures",
    ["position"],
    order.closures.map((closure, index) => ({
      ...owner,
      position: index + 1,
      at: encodeInstant(closure.at),
      actor_id: closure.actorId,
      reason: closure.reason ?? null,
      reopened_at: optionalInstant(closure.reopened?.at),
      reopened_by: closure.reopened?.actorId ?? null,
      reopened_reason: closure.reopened?.reason ?? null,
    })),
  );
  await upsert(
    session,
    "order_handovers",
    ["position"],
    order.handovers.map((handover, index) => ({
      ...owner,
      position: index + 1,
      id: handover.id,
      things: handover.things,
      received_by: handover.receivedBy,
      handed_over_by: handover.handedOverBy,
      at: encodeInstant(handover.at),
      closure: handover.closure,
    })),
    { appendOnly: true },
  );
  // Despues de las entregas: referencian la ultima que habia.
  await upsert(
    session,
    "order_reentries",
    ["position"],
    order.reentries.map((reentry, index) => ({
      ...owner,
      position: index + 1,
      id: reentry.id,
      things: reentry.things,
      brought_by: reentry.broughtBy,
      received_by: reentry.receivedBy,
      at: encodeInstant(reentry.at),
      after_handovers: reentry.afterHandovers,
    })),
    { appendOnly: true },
  );
  await upsert(
    session,
    "order_deadline_changes",
    ["position"],
    order.deadlineChanges.map((change, index) => ({
      ...owner,
      position: index + 1,
      previous_promised_at: encodeInstant(change.previousPromisedAt),
      promised_at: encodeInstant(change.promisedAt),
      at: encodeInstant(change.at),
      reason: change.reason,
      actor_id: change.actorId,
      waited_ms: change.waitedMs,
    })),
    { appendOnly: true },
  );
}

/** Columnas de la fila raiz despues de `company_id`, `id`, `number` y `type`. */
export function orderValues(order: WorkOrder): unknown[] {
  return [
    encodeJson(order.customer) ?? null,
    order.intakeId?.value ?? null,
    order.originalOrderId?.value ?? null,
    order.description ?? null,
    order.place ?? null,
    encodeInstant(order.openedAt),
    order.openedBy,
    encodeInstant(order.promisedAt),
    order.revision,
  ];
}
