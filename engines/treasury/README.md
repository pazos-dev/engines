# Treasury — motor de tesorería

Motor de tesorería multiempresa del ERP modular: registra cajas y cuentas bancarias, cobros, pagos,
anticipos, imputaciones y conciliación manual. Billing es dueño de las obligaciones (comprobantes,
notas, cuotas y vencimientos) y Treasury registra cómo se liquidan: el saldo pendiente es una vista
derivada, nunca una verdad guardada en dos motores. Treasury no emite asientos contables ni maneja
stock: publica eventos outbox versionados y el host coordina el asiento contra Contabilidad y la
lectura de obligaciones de Billing por identificadores opacos.

El diseño consolidado, las seis decisiones aprobadas (DT1–DT6), las specs y las tasks T8.1–T8.5
viven en [`odd/tasks/treasury.md`](odd/tasks/treasury.md).

## Estado

T8.1–T8.5 completas: scaffold, dominio `settlement`, comandos/queries y adaptador en memoria,
adaptador PostgreSQL con schema `treasury`/migraciones/RLS y esta documentación.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/treasury-core` | `packages/core` | Núcleo embebible: dominio puro, aplicación CQRS y adaptador en memoria |
| `@pazos-dev/treasury-postgres` | `packages/postgres` | Adaptador PostgreSQL con schema `treasury`, migraciones versionadas, RLS y repositorios |

`@pazos-dev/treasury-core` depende de `@pazos-dev/money` para importes (`Money`), tipos de cambio
(`ExchangeRate`) y montos exactos (`Decimal`); `@pazos-dev/treasury-postgres` depende del core y de
`pg`.

## Decisiones aprobadas (DT1–DT6)

| ID | Decisión |
| --- | --- |
| DT1 | Un agregado `Account` (`cash` \| `bank`) con moneda, estado y referencia contable opaca opcional; `PaymentMethod` cerrado (`cash`, `transfer`, `card`, `check`, `other`) |
| DT2 | Conciliación manual por movimiento con referencia de extracto opcional; sin importar archivos ni cruce automático |
| DT3 | Un pago o cobro sin imputación es anticipo: disponible (monto − imputaciones activas) aplicable a obligaciones futuras de la misma contraparte y moneda; la anulación devuelve disponible |
| DT4 | Movimiento en moneda distinta de la obligación: conversión al imputar con `ExchangeRate` del kernel y cotización congelada en el evento y en la imputación |
| DT5 | Saldo derivado con la misma regla en la consulta del core y en una vista SQL del schema `treasury`, sin tabla de saldo como verdad duplicada |
| DT6 | Eventos outbox versionados (cuenta, movimiento, imputación, anulación, conciliación) en la misma UoW; el host coordina el asiento contable contra Contabilidad |

## Modelo

- **Cuenta** (`Account`): tipo `cash` | `bank`, moneda, estado `active` | `closed` y referencia
  contable opaca opcional. Cerrar una cuenta es un comando explícito; no hay reapertura. Todo
  movimiento con cuenta valida existencia, estado `active` y moneda igual a la del movimiento; en
  Postgres el trigger `treasury.enforce_movement_account()` toma la fila de la cuenta con `FOR SHARE`
  al insertar el movimiento, de modo que un cierre concurrente no deja pasar el movimiento sobre
  una cuenta ya cerrada.
- **Cobro y pago** (`Receipt` / `Payment`): contraparte opaca, cuenta opcional, medio del catálogo
  cerrado, fecha, importe `Money`, moneda, referencia externa opcional, estado y clave idempotente.
  Sin imputaciones es un anticipo; el disponible es el monto menos sus imputaciones activas.
- **Obligación opaca** (`ObligationSnapshot`): id, contraparte, dirección (`receivable` o
  `payable`), documento, cuota, vencimiento y nota que entrega el host; incluye moneda y
  `obligationAmount`, el monto bruto de la obligación antes de las imputaciones de Treasury (nunca
  el saldo pendiente neto). Treasury no consulta Billing.
- **Imputación** (`Allocation`): asigna un pago (obligación `payable`) o un cobro (obligación
  `receivable`) a una obligación en parte o totalmente. La suma de imputaciones activas de un
  movimiento nunca supera su monto y las de una obligación nunca superan su `obligationAmount`
  bruto. Si la moneda difiere, convierte con `ExchangeRate` y congela la tasa. Tiene su propia
  `idempotencyKey` durable: en Postgres el único `(company_id, idempotency_key)` hace que el
  reintento devuelva `alreadyRecorded` aunque la fila de `treasury.idempotency_keys` ya no exista
  (purga o vencimiento del TTL de idempotencia).
- **Anulación** (`Cancellation`): movimiento inverso con motivo sobre pago, cobro o imputación; el
  original no se edita y la anulación devuelve el disponible.
- **Conciliación** (`Reconciliation`): marca manual de un movimiento como conciliado, con referencia
  de extracto opcional.
- **Saldo derivado** (`DerivedBalance`): `obligationAmount` menos notas menos imputaciones activas.

## Aplicación (`@pazos-dev/treasury-core`)

Comandos (`SettlementCommands`, estáticos, dependencias por parámetro):

| Comando | Efecto |
| --- | --- |
| `registerAccount` / `closeAccount` | alta de cuenta activa y cierre explícito |
| `registerPayment` / `registerReceipt` | registro idempotente de pago o cobro |
| `recordAllocation` | imputación a obligación opaca con tope de disponible y monto bruto |
| `cancelMovement` | anulación por movimiento inverso con motivo |
| `reconcileMovement` | conciliación manual con referencia de extracto opcional |

Consultas (`SettlementQueries`): `derivedBalance`, `movements` (paginación keyset estable),
`movementAvailability` (disponible/anticipo) y `reconciliationStatus`. Todas corren con
`SettlementUnitOfWork.runRead`: en Postgres abre `REPEATABLE READ READ ONLY` (o se une a la
transacción abierta del mismo ámbito; un ámbito distinto falla con `CompanyScopeMismatchError`), así
una consulta compuesta ve una foto estable y no puede escribir. `run` sigue siendo la transacción
de escritura. `movements` y `movementAvailability` devuelven el estado efectivo: un movimiento con
anulación registrada aparece `cancelled` aunque su fila inmutable siga `active`.

Cada comando corre dentro de una UoW que persiste el efecto, el registro de idempotencia (clave +
fingerprint canónico SHA-256) y el mensaje de outbox en la misma transacción. Reintentar la misma
clave devuelve el resultado original; cambiar el payload con la misma clave falla con
`IdempotencyKeyConflictError`. En Postgres la imputación además conserva su propia clave durable en
`treasury.allocations` (`unique (company_id, idempotency_key)`), por lo que `insert` distingue por
clave (`alreadyRecorded`) y por id (`idTaken`) con locks de origen/obligación y topes vigentes.

Eventos outbox (`payloadVersion: 1`, productor `treasury`): `treasury.account-registered`,
`treasury.account-closed`, `treasury.movement-registered`, `treasury.allocation-recorded`,
`treasury.movement-cancelled`, `treasury.movement-reconciled`. `treasury.outbox_delivery` cumple el
contrato transversal de `docs/outbox-inbox.md` (PK `(company_id, producer, message_id, consumer)`,
FK compuesta a `outbox_message`, RLS forzada y políticas `tenant_isolation` y `outbox_coordinator`
para `erp_outbox_coordinator`); el lease, `attempts`, `claim_id` y `last_error` son estado de
entrega propiedad del coordinador del host, no de Treasury.

Puertos (`ports.ts`, interfaces en términos de dominio): `AccountRepository`, `PaymentRepository`,
`ReceiptRepository`, `AllocationRepository`, `CancellationRepository`, `ReconciliationRepository`,
`SettlementUnitOfWork` / `SettlementTransaction`, más `IdempotencyStore`, `OutboxStore`, `Clock` e
`IdGenerator` en `application/shared`. El ámbito de empresa y el actor salen del host
(`CompanyScope`); los DTO de negocio no llevan `companyId`. El adaptador en memoria
(`createMemorySettlementStore`) implementa todos los puertos con paridad respecto de PostgreSQL.

### Adaptador PostgreSQL

El schema `treasury` persiste las fotos de obligación con `obligation_direction` y
`obligation_amount_minor` (más `idempotency_key` único por empresa) en `treasury.allocations`.
Además de los triggers de inmutabilidad y de tope de imputación, `treasury.enforce_movement_account()`
es la barrera de concurrencia entre cierre de cuenta y alta de movimientos. Las migraciones
`0001_init` y `0002_derived_balance_view` construyen tablas, constraints, triggers, políticas RLS y
el rol `erp_outbox_coordinator`; el `down` revierte en orden.

### Errores

Una clase por concepto, con constructores nombrados y `error.name` estable (extienden `DomainError`
o `ApplicationError`): `AccountError`, `PaymentError`, `ReceiptError`, `AllocationError`,
`CancellationError`, `ReconciliationError`, `DerivedBalanceError`, `IdempotencyError`,
`PaginationError`, `CompanyScopeError`, `OutboxError`, `SettlementApplicationError`. Los nombres
concretos (por ejemplo `AllocationExceedsPaymentAvailabilityError`,
`AllocationExceedsObligationBalanceError`, `IdempotencyKeyConflictError`) están fijados en los
tests de cada concepto.

## Frontera con Billing y el host

- **Billing** es dueño de obligaciones, notas y vencimientos. Treasury recibe snapshots opacos
  (con `direction` `receivable`/`payable`, `obligationAmount` bruto, contraparte y moneda) y nunca
  importa el paquete de Billing.
- **El host** fija el `CompanyScope`, entrega reloj/generador si quiere determinismo, coordina la
  lectura de obligaciones de Billing y consume los eventos outbox para pedir asientos a Contabilidad
  (DT6). La conciliación y la anulación son comandos explícitos del host; no hay importación de
  extractos (DT2).
- **Saldo derivado (DT5)**: `DerivedBalance` en core, `treasury.derived_balance_minor` y
  `treasury.derived_balances` en Postgres aplican la misma regla. `treasury.derived_balances` es una
  posición del lado de Treasury sobre las fotos persistidas en imputaciones (con `direction` y
  `obligation_amount_minor`), que descuenta solo imputaciones activas y fija `notes_minor = 0`: **no
  es una vista completa de AR/AP**. La proyección completa la arma el host combinando las
  obligaciones y notas de Billing con las imputaciones activas de Treasury; la función
  `treasury.derived_balance_minor` acepta los montos de notas para paridad exacta con el core.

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

Los tests importan el JavaScript compilado en `dist/`, así que hay que construir antes de probar. Los
tests de `postgres` corren contra PostgreSQL real con una base descartable propia
(`TREASURY_TEST_DATABASE_URL` opcional como servidor administrativo; sin ella se levanta un cluster
temporal), en orden serial.
