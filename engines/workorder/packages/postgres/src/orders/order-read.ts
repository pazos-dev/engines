/** Lectura del agregado completo en una sola sentencia: nunca mezcla dos revisiones. */
import { WorkOrder } from "@pazos-dev/workorder-core";
import type { StoredOrderDto } from "@pazos-dev/workorder-core";

import type { PgSession } from "../pg/index.js";
import { epochMs } from "./values.js";

/** Filas hijas de la orden `o` como arreglo JSON, en su orden. */
function children(table: string, object: string): string {
  return `coalesce((
    select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(${object})) order by c.position)
      from workorder.${table} c
     where c.company_id = o.company_id and c.order_id = o.id), '[]')`;
}

const ITEMS = `'id', c.id, 'kind', c.kind, 'label', c.label, 'identifiers', c.identifiers,
  'attributes', c.attributes,
  'origin', case when c.origin_order_id is not null then
    jsonb_build_object('orderId', c.origin_order_id, 'outputId', c.origin_output_id) end,
  'plannedDestination', c.planned_destination, 'destination', c.destination, 'stocked', c.stocked`;

const LINES = `'id', c.id, 'description', c.description, 'quantity', c.quantity::text,
  'service', c.service, 'itemIds', c.item_ids, 'steps', c.steps, 'assignees', c.assignees,
  'materials', c.materials, 'status', c.status, 'revision', c.revision, 'reason', c.reason,
  'heldFrom', c.held_from, 'holds', c.holds, 'executedQuantity', c.executed_quantity::text,
  'consumption', c.consumption, 'unpublishedFacts', c.unpublished_facts,
  'template', case when c.template_id is not null then
    jsonb_build_object('templateId', c.template_id, 'version', c.template_version) end,
  'estimatedMinutes', c.estimated_minutes`;

const OUTPUTS = `'id', c.id, 'kind', c.kind, 'label', c.label, 'description', c.description,
  'identifiers', c.identifiers, 'attributes', c.attributes, 'itemIds', c.item_ids,
  'replacesItem', c.replaces_item, 'plannedDestination', c.planned_destination, 'destination', c.destination, 'stocked', c.stocked`;

const CLOSURES = `'at', ${epochMs("c.at")}, 'actorId', c.actor_id, 'reason', c.reason,
  'reopened', case when c.reopened_at is not null then jsonb_build_object(
    'at', ${epochMs("c.reopened_at")}, 'actorId', c.reopened_by, 'reason', c.reopened_reason) end`;

const HANDOVERS = `'id', c.id, 'things', c.things, 'receivedBy', c.received_by,
  'handedOverBy', c.handed_over_by, 'at', ${epochMs("c.at")}, 'closure', c.closure`;

const REENTRIES = `'id', c.id, 'things', c.things, 'broughtBy', c.brought_by,
  'receivedBy', c.received_by, 'at', ${epochMs("c.at")}, 'afterHandovers', c.after_handovers`;

const DEADLINES = `'previousPromisedAt', ${epochMs("c.previous_promised_at")},
  'promisedAt', ${epochMs("c.promised_at")}, 'at', ${epochMs("c.at")}, 'reason', c.reason,
  'actorId', c.actor_id, 'waitedMs', c.waited_ms`;

const SELECT_ORDER = `select jsonb_strip_nulls(jsonb_build_object(
    'id', o.id, 'number', o.number, 'type', o.type, 'customer', o.customer,
    'intakeId', o.intake_id, 'originalOrderId', o.original_order_id,
    'description', o.description, 'place', o.place,
    'openedAt', ${epochMs("o.opened_at")}, 'openedBy', o.opened_by,
    'promisedAt', ${epochMs("o.promised_at")}, 'revision', o.revision))
  || jsonb_build_object(
    'items', ${children("order_items", ITEMS)},
    'lines', ${children("order_lines", LINES)},
    'outputs', ${children("order_outputs", OUTPUTS)},
    'closures', ${children("order_closures", CLOSURES)},
    'handovers', ${children("order_handovers", HANDOVERS)},
    'reentries', ${children("order_reentries", REENTRIES)},
    'deadlineChanges', ${children("order_deadline_changes", DEADLINES)}) as stored
  from workorder.orders o`;

type Instant = number;

/** La forma JSON trae los instantes como milisegundos y los hechos materiales como texto. */
interface OrderJson extends Omit<StoredOrderDto, "openedAt" | "promisedAt" | "deadlineChanges"> {
  readonly openedAt: Instant;
  readonly promisedAt: Instant;
  readonly deadlineChanges: readonly (Omit<
    StoredOrderDto["deadlineChanges"][number],
    "previousPromisedAt" | "promisedAt" | "at"
  > & {
    readonly previousPromisedAt: Instant;
    readonly promisedAt: Instant;
    readonly at: Instant;
  })[];
}

function toOrder(stored: OrderJson): WorkOrder {
  return WorkOrder.rehydrate({
    ...stored,
    openedAt: new Date(stored.openedAt),
    promisedAt: new Date(stored.promisedAt),
    deadlineChanges: stored.deadlineChanges.map((change) => ({
      ...change,
      previousPromisedAt: new Date(change.previousPromisedAt),
      promisedAt: new Date(change.promisedAt),
      at: new Date(change.at),
    })),
    lines: stored.lines.map((line) => ({
      ...line,
      unpublishedFacts: line.unpublishedFacts.map((fact) => ({
        ...fact,
        recordedAt: new Date(fact.recordedAt),
      })),
    })),
  });
}

/** `tail` es la clausula posterior al `from`, con `o` como alias de la orden. */
export async function selectOrders(
  session: PgSession,
  tail: string,
  values: unknown[],
): Promise<WorkOrder[]> {
  const { rows } = await session.query<{ stored: OrderJson }>(`${SELECT_ORDER} ${tail}`, values);
  return rows.map((row) => toOrder(row.stored));
}
