# Treasury — motor de tesorería

Motor de tesorería multiempresa del ERP modular: registra cajas y cuentas bancarias, cobros, pagos,
anticipos, imputaciones y conciliación manual. Billing es dueño de las obligaciones (comprobantes,
notas, cuotas y vencimientos) y Treasury registra cómo se liquidan: el saldo pendiente es una vista
derivada, nunca una verdad guardada en dos motores. Treasury no emite asientos contables ni maneja
stock: publica eventos outbox versionados y el host coordina el asiento contra Contabilidad y la
lectura de obligaciones de Billing por identificadores opacos.

El diseño consolidado, las seis decisiones aprobadas (DT1–DT6), las specs y las tasks T8.1–T8.5
viven en [`odd/tasks/treasury.md`](odd/tasks/treasury.md).

## Estado del scaffold (T8.1)

T8.1 crea únicamente la estructura publicable del motor: los paquetes `core` y `postgres`, sus
barriles vacíos, la skill local de ingeniería pragmática, este README y la documentación mínima del
motor. **No hay todavía** dominio, puertos, errores, schema, migraciones, SQL, stores ni adaptadores
en memoria; esos contratos se implementan y documentan en las tasks siguientes (T8.2+ para dominio de
cuentas, pagos e imputaciones, T8.3+ para aplicación y adaptador en memoria, T8.4+ para persistencia
y T8.5 para la documentación final).

Los tests actuales sólo fijan que la superficie de runtime de ambos paquetes arranca vacía. No
requieren PostgreSQL.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/treasury-core` | `packages/core` | Núcleo embebible: dominio puro y aplicación CQRS, sin framework, I/O ni base de datos |
| `@pazos-dev/treasury-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `treasury`, migraciones versionadas, RLS y repositorios (task futura) |

`@pazos-dev/treasury-core` depende de `@pazos-dev/money` para importes (`Money`), tipos de cambio
(`ExchangeRate`) y montos exactos (`Decimal`); `@pazos-dev/treasury-postgres` depende del core y de
`pg`.

## Decisiones aprobadas (DT1–DT6)

| ID | Decisión |
| --- | --- |
| DT1 | Un agregado `Account` (`cash` \| `bank`) con moneda, estado y referencia contable opaca opcional; `PaymentMethod` cerrado (`cash`, `transfer`, `card`, `check`, `other`) |
| DT2 | Conciliación manual por movimiento con referencia de extracto opcional; sin importar archivos ni cruce automático |
| DT3 | Un pago sin imputación es anticipo: disponible (monto − imputaciones) aplicable a obligaciones futuras de misma contraparte y moneda; la anulación devuelve disponible |
| DT4 | Pago en moneda distinta de la obligación: conversión al imputar con `ExchangeRate` del kernel y cotización congelada en el evento |
| DT5 | Saldo derivado con la misma regla en la consulta del core y en una vista SQL del schema `treasury`, sin tabla de saldo como verdad duplicada |
| DT6 | Eventos outbox versionados (movimiento, anulación, imputación) en la misma UoW; el host coordina el asiento contable contra Contabilidad |

El detalle de cada decisión, los límites y los criterios de aceptación por task están en el
[plan](odd/tasks/treasury.md); este scaffold no anticipa esas decisiones.

## Contratos transversales

- [`docs/engineering-standard.md`](../../docs/engineering-standard.md) — estándar de ingeniería y
  reglas de escritura obligatorias.
- [`docs/multiempresa.md`](../../docs/multiempresa.md) — `CompanyScope`, pool compartido y RLS con
  `app.company_id` transaccional.
- [`docs/migraciones.md`](../../docs/migraciones.md) — migraciones `NNNN_nombre.{up,down}.sql`,
  checksum, bloqueo consultivo y verificación.
- [`docs/idempotencia.md`](../../docs/idempotencia.md) — claves idempotentes, fingerprint canónico,
  concurrencia, replay y retención.
- [`docs/outbox-inbox.md`](../../docs/outbox-inbox.md) — outbox transaccional, inbox, lease y
  coordinación durable del host.

## Skill local

La skill obligatoria adaptada del estándar pragmático v3.0 vive en
[`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md), con
sus referencias de capa, pruebas, reglas y checklist.

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo los paquetes de Treasury (el core primero, porque el adaptador typechequea contra
sus declaraciones):

```bash
pnpm --filter @pazos-dev/treasury-core run build
pnpm --filter @pazos-dev/treasury-core run test
pnpm --filter @pazos-dev/treasury-postgres run build
pnpm --filter @pazos-dev/treasury-postgres run test
```

Los tests importan el JavaScript compilado en `dist/`, así que hay que construir antes de probar. En
T8.1 no hay pruebas de base de datos.
