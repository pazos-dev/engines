# @pazos-dev/workorder-core

Núcleo embebible del motor de órdenes de trabajo WorkOrder: dominio puro y aplicación CQRS, sin
framework, I/O, reloj ni base de datos.

- `WorkOrderCommands`: abrir ingreso y orden (número correlativo por empresa desde `OT-1000`), agregar
  cosas y líneas, reprogramar el plazo y operar líneas por nombre (iniciar, poner en espera, retomar,
  cancelar, cambiar alcance, cosas, responsables y pasos). Autorizar y completar todavía no existen.
- `NoteCommands` / `NoteQueries`: notas y diagnósticos versionados de una orden, con adjuntos opacos y
  destino opcional (una línea o una cosa). Viven fuera del agregado: no cambian la orden ni su revisión.
  `correctNote` exige `expectedVersion` y crea una versión nueva con el contenido completo (omitir
  `attachmentIds` la deja sin adjuntos); nada se edita ni se borra. El hecho queda en el historial de
  la orden.
- `WorkOrderQueries`: orden por id o número, listado con filtros y cursor, historial de orden e ingreso
  y tiempo esperado.
- Cada comando exige `idempotencyKey` y el `actorId` del `CompanyScope` que arma el host; toda mutación
  de una orden exige `expectedRevision`. Estado, historial y clave quedan en una sola unidad de trabajo.
- El host inyecta el reloj único del backend. `createMemoryWorkOrderStore({ clock })` es el adaptador
  en memoria; PostgreSQL llega en su propio paquete.
- Dependencia autorizada: `@pazos-dev/money` para las cantidades exactas (`Decimal`). El motor no guarda
  dinero.
- La superficie se amplía por task según [`odd/tasks/workorder.md`](../../odd/tasks/workorder.md).

## Tests

`node:test` sobre `dist/` (`tests/public-api.test.mjs`). Construir antes de probar:

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-core run test
```

El hub del motor y los contratos transversales están en el
[README de WorkOrder](../../README.md).
