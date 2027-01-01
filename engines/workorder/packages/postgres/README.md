# @pazos-dev/workorder-postgres

Adaptador PostgreSQL del motor de órdenes de trabajo WorkOrder. Implementa la unidad de trabajo de
`@pazos-dev/workorder-core` para órdenes, ingresos, notas, historial, numeración, idempotencia,
autorizaciones, ejecuciones, hechos materiales, plantillas, tiempo trabajado, turnos, planes
preventivos y outbox.

```js
import { Pool } from "pg";
import { WorkOrderDb, runWorkOrderMigrations } from "@pazos-dev/workorder-postgres";

await runWorkOrderMigrations(ownerPool);
const db = WorkOrderDb.connect(appUrl, { clock }); // el reloj es el del backend (S30)
```

## Outbox y coordinador del host

Los comandos escriben `outbox_message` en la transacción del hecho; `db.listOutboxMessages(scope)` los
lee. El coordinador del host usa `PgOutboxDeliveryStore` sobre una conexión con un rol miembro de
`erp_outbox_coordinator` ([docs/outbox-inbox.md](../../../../docs/outbox-inbox.md)):

```js
const store = new PgOutboxDeliveryStore(new PgSession(coordinatorPool));
await store.route(scope, { routes: { "workorder.order-closed": ["inventory"] }, limit: 50 });
const claimed = await store.claim(scope, {
  consumer: "inventory",
  worker: "w1",
  limit: 10,
  leaseMs: 60_000,
  maxAttempts: 5,
});
// renewLease mientras trabaja; después markDone o markFailed. requeue reabre las `failed`.
```

Cada llamada se acota a una empresa: el coordinador puede listar `company_id` pendientes porque su
política ve todas las filas del outbox, y no accede a otras tablas. Leases y reintentos usan el reloj
de la base. WorkOrder solo produce: no tiene inbox.

## Esquema `workorder`

- `orders` y sus partes: `order_items`, `order_lines`, `order_outputs`, `order_closures`,
  `order_handovers`, `order_reentries` (migración 0009, S35, que agrega además `order_outputs.replaces_item`), `order_deadline_changes`. Pasos, responsables, esperas, materiales, consumo y
  hechos pendientes de publicar van como `jsonb` dentro de la línea.
- `intakes`, `notes`, `note_versions`, `history`, `order_counters`, `idempotency_keys`.
- Migración `0011` (S35): `order_items.stocked`, la entrada que ya fue a stock.
- Migración `0010` (S36): `executions.line_revision` / `authorization_id` y
  `material_facts.reverses_fact_id` ([backfill y `down`](../../README.md#postgresql)).
- `authorizations`, `executions`, `material_facts` (solo agregan) y `outbox_message`,
  `outbox_delivery` (migración 0002).
- `work_templates`, `work_template_versions` (solo agrega) y `template_counters` (posición del
  listado por empresa, en orden de confirmación), más el origen de las líneas copiadas en
  `order_lines` (migración 0004). El `down` de 0004 se niega si hay plantillas o esos datos.
- `time_entries`, `time_corrections` (solo agrega) y `time_counters` (migración 0005). Lo medido de
  una carga cortada no cambia y ninguna se borra. El `down` de 0005 se niega si hay tiempo cargado.
- `appointments` y `appointment_counters` (migración 0006). Una exclusión con `btree_gist` y
  `tstzrange` por empresa y técnico impide que dos turnos no cancelados se pisen, y las escrituras de
  un técnico se ponen en fila con un bloqueo consultivo para no terminar en deadlock. Un turno
  realizado o cancelado no cambia y ninguno se borra. El `down` de 0006 se niega si hay turnos y no
  borra la extensión.
- `preventive_plans`, `preventive_counters` y, solo de agregado, `preventive_plan_versions`,
  `preventive_readings` y `preventive_occurrences` (migración 0007). Cada vencimiento o umbral es
  único por empresa y plan, y los de una misma generación comparten la orden: repetir una generación no duplica la orden aunque las claves idempotentes
  hayan vencido. El `down` de 0007 se niega si hay planes.
- Un índice único parcial sobre el origen de `order_items` hace que una salida entre como cosa una
  sola vez (migración 0008, S34). El `up` se niega si ya hay salidas recibidas más de una vez; el
  encabezado del archivo dice cómo ubicarlas. El `down` solo quita el índice.
- El estado técnico no se guarda: el filtro lo deriva de las líneas (R1).
- Los instantes se guardan entre los años 1 y 9999; fuera de ese rango falla la escritura.

## Roles y RLS

Todas las tablas de negocio tienen `ENABLE` + `FORCE ROW LEVEL SECURITY` sobre `app.company_id`, que
el adaptador fija en cada transacción. Las migraciones corren con el rol dueño; el host crea el rol de
la aplicación (ni dueño ni `BYPASSRLS`). Los permisos exactos por tabla están en el
[README del motor](../../README.md#roles-y-permisos).

`runRead` abre `REPEATABLE READ READ ONLY`. Las claves idempotentes vencen a los 30 días
(`expires_at`); su limpieza periódica queda a cargo del host.

## Tests

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-postgres run build
pnpm --filter @pazos-dev/workorder-postgres run test
```

Corren contra PostgreSQL real en una base temporal `workorder_test_*`: un cluster descartable
(`initdb`/`pg_ctl` en el PATH) o, con `WORKORDER_TEST_DATABASE_URL`, una base nueva creada en ese
servidor. Nunca leen `DATABASE_URL`.
