# WorkOrder — motor de órdenes de trabajo

Motor de órdenes de trabajo multiempresa del ERP modular. Una orden es una transformación: recibe
cosas (entradas), les aplica un trabajo (líneas, pasos, materiales, diagnóstico, tiempo y turnos) y
devuelve resultados (salidas). Sirve para órdenes de cliente y órdenes internas del taller.

Las specs (S17–S33), el diseño acordado (R1–R8) y las tasks T9.1–T9.14 viven en
[`odd/tasks/workorder.md`](odd/tasks/workorder.md).

## Estado

T9.1: scaffold de los dos paquetes y skill local. Todavía no hay dominio, puertos, errores,
migraciones ni repositorios.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/workorder-core` | `packages/core` | Núcleo embebible: dominio puro, aplicación CQRS y adaptador en memoria |
| `@pazos-dev/workorder-postgres` | `packages/postgres` | Adaptador PostgreSQL con migraciones versionadas, RLS y repositorios |

La tabla describe el destino de cada paquete según el plan. `@pazos-dev/workorder-core` depende de
`@pazos-dev/money` solo por las cantidades exactas (`Decimal`);
`@pazos-dev/workorder-postgres` depende del core y de `pg`.

## Fronteras

- Ids opacos y snapshots que entrega el host; ningún motor importa el paquete de otro.
- Fuera del motor: precios, impuestos y cobros; stock; garantías y reclamos; archivos y PDF;
  usuarios y permisos; avisos; horarios laborales, feriados y búsqueda de huecos libres.
- El motor no tiene reloj propio: lo recibe por puerto. No mueve stock: publica por outbox y el host
  coordina con Inventory.

## Contratos transversales

- [`docs/engineering-standard.md`](../../../docs/engineering-standard.md)
- [`docs/multiempresa.md`](../../../docs/multiempresa.md)
- [`docs/migraciones.md`](../../../docs/migraciones.md)
- [`docs/idempotencia.md`](../../../docs/idempotencia.md)
- [`docs/outbox-inbox.md`](../../../docs/outbox-inbox.md)

## Skill local

La skill obligatoria de ingeniería pragmática vive en
[`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md).

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo los paquetes de WorkOrder (el core primero, porque el adaptador typechequea contra
sus declaraciones):

```bash
pnpm --filter @pazos-dev/workorder-core run build
pnpm --filter @pazos-dev/workorder-core run test
pnpm --filter @pazos-dev/workorder-postgres run build
pnpm --filter @pazos-dev/workorder-postgres run test
```
