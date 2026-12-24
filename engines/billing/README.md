# Billing — motor comercial modular

Motor comercial multiempresa del ERP modular: cubre ventas, compras, facturación, cumplimiento físico
y obligaciones de pago como hechos diferenciados de un mismo motor. No reemplaza a los motores con los
que se coordina: Inventory conserva el stock físico, Treasury la liquidación, Contabilidad los
asientos, Pricing los precios de catálogo, Warranty las garantías y el host coordina permisos,
snapshots y referencias opacas. Todo importe, tasa y reparto usa el kernel `@pazos-dev/money`; Billing
no usa `number` para cálculos monetarios.

El diseño consolidado, las 18 decisiones aprobadas (DB11–DB28), las specs S1, S5, S6, S8, S9 y S10 y
las tasks T5.1–T5.16 viven en [`odd/tasks/billing.md`](odd/tasks/billing.md).

## Estado actual

T5.1 dejó el scaffold publicable del motor y la skill `pragmatic-engineering` adaptada a Billing.
T5.2 incorpora los fundamentos transversales: `CompanyScope` y puertos de unidad de trabajo,
sesión/transacción compartida en PostgreSQL con `app.company_id` transaccional, migraciones
versionadas del schema `billing` con RLS forzada, y los primitivos durables de idempotencia, outbox
e inbox. T5.3 agrega el cálculo comercial exacto (líneas tipadas, precios con snapshot, descuentos
por línea/globales, impuestos inclusivos/exclusivos, moneda y redondeo congelado) y la configuración
versionada de definiciones tributarias y políticas de redondeo por empresa, con su adaptador
PostgreSQL (`0002_configuration`). Los agregados comerciales y casos de uso llegan en T5.4+.

## Integraciones verificadas solo por contrato

T5.14 cubre los flujos completos y la concurrencia contra PostgreSQL real, pero las integraciones
cuyos motores o adaptadores externos todavía no están disponibles se verifican **solo por contrato y
dobles funcionales** (fakes), no como integración real de extremo a extremo:

- **Inventory real**: `StockPort` se ejercita con el doble fiel de reservas/consumo/recepción/devolución;
  el adaptador real sobre las tablas de Inventory queda para su tarea de integración.
- **Contabilidad**: `PostingJob` y `getPostingDispatch` producen asientos balanceados y claves
  estables; el asiento real, períodos y libros son del host/Contabilidad.
- **Treasury**: las obligaciones y sus correcciones se persisten e inmutan; cobros, pagos,
  imputaciones, saldos a favor y reembolsos quedan fuera de Billing.
- **Valuation**: `billing.cost-recorded` transporta el desglose y los deltas de costo; la valoración
  y el costo de venta pertenecen a Valuation.
- **Warranty**: los hechos `billing.warranty-grant-requested` se persisten con cobertura, unidades y
  política; las garantías otorgadas, reclamos y resoluciones viven en Warranty.
- **DGI/CFE**: `FiscalPort` y el worker se prueban con un fake funcional (timeout = `pending`,
  consulta previa y reconciliación); el adaptador fiscal y DGI/CFE reales quedan en T12/host.
- **Host worker**: el coordinador durable de outbox/inbox, lease, enrutamiento y reintentos se prueba
  por el contrato de los stores; su servicio de proceso queda en el host.

## Cálculo y configuración (T5.3)

- `CommercialCalculation.calculate` valida y congela el resultado con `RoundingPolicy` (defaults
  `HALF_UP` + `per-line`). La secuencia aprobada A2/L24 es bruto → descuento de línea → neto →
  descuento global repartido con `Money.allocate` por neto de línea → impuestos; exclusivo
  `round(neto × tasa)`; inclusivo aditivo `round(incluido × tasa / (1 + Σ))` con
  `base = incluido − Σ impuestos`; `per-tax` suma bases por definición, multiplica una vez y reparte
  por base. Los totales siempre cumplen `total = net + impuestos` en unidades menores y se rechaza
  overflow `BIGINT`/`Decimal` sin truncar.
- `TaxDefinition` es una versión inmutable por empresa y código con vigencia `[validFrom, validUntil)`
  y tratamiento de compra `credit`/`cost`; no se solapan vigencias del mismo código. Los snapshots
  del cálculo conservan definición, tasa, base, importe y tratamiento aunque la configuración cambie.
- `RoundingPolicySetting` fija `RoundingPolicy` por empresa y tipo de documento. Los puertos
  `TaxDefinitionStore` y `RoundingPolicyStore` se implementan en `@pazos-dev/billing-postgres` y se
  exponen como `BillingDb.taxDefinitions` y `BillingDb.roundingPolicies`.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/billing-core` | `packages/core` | Dominio puro y aplicación CQRS, independiente de persistencia y frameworks |
| `@pazos-dev/billing-postgres` | `packages/postgres` | Schema `billing`, migraciones versionadas, RLS, repositorios y Unit of Work |
| `@pazos-dev/billing-bench` | `bench` | Paquete privado de benchmarks reproducibles; fuera de `pnpm check`, dentro de lint/format |

## Benchmarks

`engines/billing/bench` contiene el harness reproducible de T5.15 (core de cálculo/obligaciones y
adaptador PostgreSQL con series, consumo, outbox, consultas e idempotencia), sus parámetros, semilla
fija y límites. Se corre a mano con
`pnpm --filter @pazos-dev/billing-bench run bench` y escribe resultados reales en
`engines/billing/bench/results/<fecha>-<commit>.md`; no forma parte de `pnpm check`. Ver
[`bench/README.md`](bench/README.md).

## Límites y módulos

Dentro del core las responsabilidades se separan en módulos: `sales` (presupuestos, pedidos y
ventas), `purchases` (pedidos de compra y compras), `invoicing` (facturas, impuestos, series y
notas), `fulfillment` (entregas, recepciones, devoluciones y reservas) y `obligations` (cuotas,
importes y vencimientos). Se comparte sólo la semántica común (dinero, cantidad, descuentos,
impuestos y moneda); `Sale` y `Purchase` conservan entidades y reglas propias.

Hechos diferenciados:

- **Facturación**: parcial y consolidada, con trazabilidad por línea de origen y saldo facturable
  validado bajo concurrencia; el comprobante emitido es inmutable.
- **Cumplimiento físico**: `Delivery`, `GoodsReceipt` y `Return` referencian la demanda comercial y
  solicitan operaciones a Inventory mediante puertos; reservar no mueve stock físico.
- **Obligaciones**: `PaymentObligation` por cobrar o pagar, en una cuota o varias que suman
  exactamente el importe exigible; Treasury registra cómo se liquida y el saldo se deriva.
- **Precios e impuestos**: snapshots de precios, descuentos, impuestos, moneda, conversión y política
  de redondeo al confirmar o emitir; una configuración posterior no reescribe documentos históricos.

## No negociables

- Exportaciones con nombre y un `index.ts` de barril por carpeta; ESM `NodeNext` con `.js` en los
  imports relativos; tipos con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores por concepto con constructores nombrados, extendiendo `DomainError` o `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos; los puertos viven en `application`.
- Un motor no importa el paquete de otro motor: sólo ids opacos y snapshots que entrega el host.
- El contexto de empresa y el actor vienen del host (`CompanyScope`); no se acepta un `companyId`
  libre del DTO comercial. En Postgres, RLS forzada por transacción con `app.company_id`.
- Outbox transaccional, idempotencia por ámbito y coordinación durable conforme a
  `docs/outbox-inbox.md` e `docs/idempotencia.md`.
- Cero `number` para dinero, tasas o cantidades exactas: `Money`, `Decimal`, `Currency`,
  `ExchangeRate` y `RoundingMode` del kernel.

## API pública

`@pazos-dev/billing-core` y `@pazos-dev/billing-postgres` exportan desde su raíz. Cada task agrega
los símbolos mínimos necesarios y los fija en `tests/public-api.test.mjs`. En T5.2 el core expone
`CompanyScope`, la jerarquía `DomainError`/`ApplicationError` y los errores/puertos de idempotencia y
outbox; el adaptador expone `BillingDb`, `PgSession`, `PgUnitOfWork`, el runner de migraciones y los
helpers exactos de persistencia de Money/Decimal.

## Plan y especificaciones

- Plan de la tarea: [`odd/tasks/billing.md`](odd/tasks/billing.md) (fase 3, specs S1, S5, S6, S8, S9,
  S10; decisiones DB11–DB28).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).
- Skill obligatoria del motor:
  [`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md),
  [`docs/idempotencia.md`](../../docs/idempotencia.md),
  [`docs/outbox-inbox.md`](../../docs/outbox-inbox.md).

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo un paquete:

```bash
pnpm --filter @pazos-dev/billing-core run build
pnpm --filter @pazos-dev/billing-core run test
pnpm --filter @pazos-dev/billing-postgres run build
pnpm --filter @pazos-dev/billing-postgres run test
```
