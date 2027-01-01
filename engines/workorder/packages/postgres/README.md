# @pazos-dev/workorder-postgres

Adaptador PostgreSQL del motor de órdenes de trabajo WorkOrder. Implementa la unidad de trabajo de
`@pazos-dev/workorder-core` para órdenes, ingresos, notas, historial, numeración e idempotencia.

```js
import { Pool } from "pg";
import { WorkOrderDb, runWorkOrderMigrations } from "@pazos-dev/workorder-postgres";

await runWorkOrderMigrations(ownerPool);
const db = WorkOrderDb.connect(appUrl, { clock }); // el reloj es el del backend (S30)
```

## Qué todavía no persiste

Los puertos de autorizaciones, ejecuciones, hechos materiales y outbox llegan en T9.8: toda llamada
falla con `PersistenceNotAvailableError` y la transacción completa se revierte. Por eso, hasta
entonces, fallan también los comandos que los usan: autorizar, ejecutar, consumir material, abrir o
ampliar una orden interna con líneas, cerrar y registrar entregas.

## Esquema `workorder`

- `orders` y sus partes: `order_items`, `order_lines`, `order_outputs`, `order_closures`,
  `order_handovers`, `order_deadline_changes`. Pasos, responsables, esperas, materiales, consumo y
  hechos pendientes de publicar van como `jsonb` dentro de la línea.
- `intakes`, `notes`, `note_versions`, `history`, `order_counters`, `idempotency_keys`.
- El estado técnico no se guarda: el filtro lo deriva de las líneas (R1).
- Los instantes se guardan entre los años 1 y 9999; fuera de ese rango falla la escritura.

## Roles y RLS

Todas las tablas tienen `ENABLE` + `FORCE ROW LEVEL SECURITY` sobre `app.company_id`, que el
adaptador fija en cada transacción. Las migraciones corren con el rol dueño; el host crea el rol de
la aplicación (ni dueño ni `BYPASSRLS`) y le otorga `usage` sobre el schema, `select, insert, update,
delete` sobre las tablas, y solo `select, insert` sobre `notes`, `note_versions` e `history`.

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
