// Ordenes sinteticas: una plantilla por tamaño escrita con el adaptador y clonada por SQL.
import { Decimal } from "@pazos-dev/money";
import { OrderNumber, WorkOrder } from "@pazos-dev/workorder-core";

const DAY = 86_400_000;
export const scope = Object.freeze({ companyId: "bench", actorId: "bench-actor" });

const ORDER_TABLES = ["orders", "order_outputs", "order_items", "order_lines"];

const one = () => Decimal.fromDecimal("1");

/** Orden interna: sus lineas no dependen de una autorizacion del cliente. */
function template(id, number, lineCount) {
  const now = Date.now();
  return WorkOrder.create({
    id,
    number: new OrderNumber(number),
    type: "internal",
    items: [{ id: "i1", kind: "board", label: "Placa", plannedDestination: "scrap" }],
    lines: Array.from({ length: lineCount }, (_, index) => ({
      id: `l${index + 1}`,
      description: `Trabajo ${index + 1}: revisar, reparar y probar el componente`,
      quantity: one(),
      itemIds: ["i1"],
      steps: [
        { id: "s1", label: "Diagnosticar" },
        { id: "s2", label: "Probar" },
      ],
      assignees: ["tec-1"],
      materials: [{ materialRef: "flux", quantity: one(), unit: "ml" }],
    })),
    outputs: [
      {
        id: "o1",
        kind: "board",
        label: "Repuesto",
        description: "Pieza recuperada",
        itemIds: ["i1"],
        replacesItem: false,
        plannedDestination: "to_stock",
      },
    ],
    openedAt: new Date(now),
    openedBy: scope.actorId,
    promisedAt: new Date(now + 7 * DAY),
  });
}

/** La misma orden lista para cerrar: lineas done y cosas con destino. */
function finished(order) {
  let next = order;
  for (const { id } of order.lines) {
    next = next
      .updateLine(id.value, (line) => line.start())
      .updateLine(id.value, (line) => line.execute(one()));
  }
  const at = new Date();
  const dispose = (current, kind, id, destination) =>
    current.recordDestination({
      target: { kind, id },
      destination,
      reason: "bench",
      at,
      actorId: scope.actorId,
    });
  return dispose(dispose(next, "item", "i1", "scrap"), "output", "o1", "to_stock");
}

/**
 * Deja `open` ordenes abiertas `open-N` y `closable` listas para cerrar `done-N`, todas con
 * `lineCount` lineas.
 */
export async function seedOrders({ unitOfWork, admin }, { lineCount, open, closable }) {
  const groups = [
    ["open", open, template("open-0", 1000, lineCount)],
    ["done", closable, finished(template("done-0", 1001, lineCount))],
  ];
  let number = 2000;
  for (const [prefix, copies, order] of groups) {
    await unitOfWork.run(scope, (tx) => tx.orders.insert(order));
    for (const table of ORDER_TABLES) await clone(admin, table, prefix, copies, number);
    number += copies;
  }
  await admin.query("vacuum analyze");
  // La revision con la que quedan las ordenes a cerrar: la plantilla se armo cambio a cambio.
  return { closableRevision: groups[1][2].revision };
}

/** Copia las filas de `<prefix>-0` a `<prefix>-1..copies`, sin las columnas generadas. */
async function clone(admin, table, prefix, copies, firstNumber) {
  const { rows } = await admin.query(
    `select column_name as name from information_schema.columns
      where table_schema = 'workorder' and table_name = $1 and is_generated = 'NEVER'
      order by ordinal_position`,
    [table],
  );
  const columns = rows.map((row) => row.name);
  const key = table === "orders" ? "id" : "order_id";
  const changes =
    table === "orders"
      ? `'id', $1::text || '-' || n, 'number', $3::int + n`
      : `'order_id', $1::text || '-' || n`;
  // `$3` solo aparece al clonar la orden.
  const values = [prefix, copies, ...(table === "orders" ? [firstNumber] : [])];
  await admin.query(
    `insert into workorder.${table} (${columns.join(", ")})
     select ${columns.map((column) => `r.${column}`).join(", ")}
       from workorder.${table} t
      cross join generate_series(1, $2::int) n
      cross join lateral jsonb_populate_record(t, jsonb_build_object(${changes})) r
      where t.${key} = $1::text || '-0'`,
    values,
  );
}
