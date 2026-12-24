# Billing — motor comercial modular

Motor comercial multiempresa del ERP modular: cubre ventas, compras, facturación, cumplimiento físico
y obligaciones de pago como hechos diferenciados de un mismo motor. No reemplaza a los motores con
los que se coordina: Inventory conserva el stock físico, Treasury la liquidación, Contabilidad los
asientos, Pricing los precios de catálogo, Warranty las garantías y el host coordina permisos,
snapshots y referencias opacas. Todo importe, tasa y reparto usa `@pazos-dev/money`; Billing no usa
`number` para cálculos monetarios.

El diseño consolidado, las 18 decisiones aprobadas (DB11–DB28), las specs S1, S5, S6, S8, S9 y S10 y
las tasks T5.1–T5.16 viven en [`odd/tasks/billing.md`](odd/tasks/billing.md).

## Documentación

| Documento | Contenido |
| --- | --- |
| [`README.md`](README.md) | Este hub: alcance, paquetes, ejemplos, límites y gates. |
| [`docs/schema.md`](docs/schema.md) | Schema `billing`, tablas por migración `0001`–`0012`, RLS y notas del runner. |
| [`docs/operaciones.md`](docs/operaciones.md) | Contratos públicos, errores, idempotencia, catálogo outbox/inbox y runbooks de posteo y fiscal. |
| [`docs/readiness.md`](docs/readiness.md) | Checklist de aceptación de T5, evidencia de gates y límites conocidos. |
| [`bench/README.md`](bench/README.md) | Metodología, escenarios y límites de los benchmarks reproducibles (T5.15). |

## Estado

T5.1–T5.16 están implementadas y verificadas. La evidencia de gates, la cobertura de specs y los
límites declarados se consolidan en [`docs/readiness.md`](docs/readiness.md). Las integraciones con
motores/adaptadores aún no disponibles se verifican **solo por contrato y dobles funcionales** (ver
[Integraciones](#integraciones-verificadas-solo-por-contrato)); no se declara integración real de
extremo a extremo.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/billing-core` | `packages/core` | Dominio puro y aplicación CQRS, independiente de persistencia y frameworks |
| `@pazos-dev/billing-postgres` | `packages/postgres` | Schema `billing`, migraciones versionadas, RLS, repositorios y Unit of Work |
| `@pazos-dev/billing-bench` | `bench` | Paquete privado de benchmarks reproducibles; fuera de `pnpm check`, dentro de lint/format |

## Uso rápido

Cálculo exacto sin persistencia:

```ts
import { CommercialCalculation, RoundingPolicy } from "@pazos-dev/billing-core";
import { Currency, Decimal, Money } from "@pazos-dev/money";

const currency = Currency.create("UYU", 2);
const calculation = CommercialCalculation.calculate({
  currency,
  pricesIncludeTaxes: false,
  roundingPolicy: new RoundingPolicy({ mode: "HALF_UP", taxTiming: "per-line" }),
  lines: [
    {
      lineId: "l1",
      kind: "service",
      sellableId: "svc-1",
      quantity: Decimal.fromDecimal("2"),
      unitPrice: {
        kind: "reference",
        source: "list",
        referenceId: "list-1",
        referencePrice: Money.fromDecimal("100.00", currency),
      },
      taxes: [
        {
          status: "taxed",
          definition: {
            taxDefinitionId: "iva-22",
            code: "IVA22",
            name: "IVA 22%",
            rate: Decimal.fromDecimal("0.22"),
            purchaseTreatment: "credit",
          },
        },
      ],
    },
  ],
});
```

Persistencia con contexto de empresa y migraciones: la clase de invocación `Billing` se instancia
una vez con `BillingDb` y los puertos del host (`StockPort`, `FiscalPort`, reloj y ámbito):

```ts
import { Billing, CompanyScope } from "@pazos-dev/billing-core";
import { BillingDb, runBillingMigrations } from "@pazos-dev/billing-postgres";
import { Pool } from "pg";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await runBillingMigrations(pool);
const db = BillingDb.connect(process.env.DATABASE_URL!);

const billing = new Billing(db, {
  scope: CompanyScope.from({ companyId: "company-a", actorId: "user-1" }),
  clock: { now: () => new Date() },
  stock, // StockPort implementado por el host sobre la misma sesión/UoW
  fiscal, // FiscalPort implementado por el host/DGI/CFE
});

await billing.registerSeries({
  id: "series-1",
  documentType: "sale-invoice",
  seriesCode: "A",
  numbering: "internal",
});
const invoice = await billing.issueInvoice("inv-1", { idempotencyKey: "issue-1" });
const page = await billing.listInvoices({ limit: 50 });
await db.close();
await pool.end();
```

`Billing` es la clase de invocación única del motor: expone las operaciones públicas (comandos y
consultas) como métodos y cada método abre su unidad de trabajo con el `CompanyScope` fijado
(una transacción anidada con el mismo ámbito se une a la del host). `BillingDb.billing(options)`
construye la misma instancia. Las clases estáticas `*Commands`/`*Queries` siguen disponibles como
superficie interna/avanzada; el detalle de métodos, contratos, errores y runbooks está en
[`docs/operaciones.md`](docs/operaciones.md).

## Arquitectura y módulos

Dentro del core las responsabilidades se separan en módulos: `sales` (presupuestos, pedidos y
ventas), `purchases` (pedidos de compra y compras), `invoicing` (facturas, impuestos, series y
notas), `fulfillment` (entregas, recepciones, devoluciones y reservas), `obligations` (cuotas,
importes y vencimientos), `integration` (posteo contable) y `fiscal` (autorización fiscal). Se
comparte sólo la semántica común (dinero, cantidad, descuentos, impuestos y moneda); `Sale` y
`Purchase` conservan entidades y reglas propias.

Hechos diferenciados:

- **Facturación**: parcial y consolidada, con trazabilidad por línea de origen y saldo facturable
  validado bajo concurrencia; el comprobante emitido es inmutable.
- **Cumplimiento físico**: `Delivery`, `GoodsReceipt` y `Return` referencian la demanda comercial y
  solicitan operaciones a Inventory mediante `StockPort`; reservar no mueve stock físico.
- **Obligaciones**: `PaymentObligation` por cobrar o pagar, en una cuota o varias que suman
  exactamente el importe exigible; Treasury registra cómo se liquida y el saldo se deriva.
- **Precios e impuestos**: snapshots de precios, descuentos, impuestos, moneda, conversión y política
  de redondeo al confirmar o emitir; una configuración posterior no reescribe documentos históricos.
- **Contabilidad y fiscal**: un `PostingJob` por hecho económico (facturas y notas) y una
  `FiscalOperation` independiente cuando la configuración lo exige; outbox transaccional para ambos.

## Cálculo y configuración

- `CommercialCalculation.calculate` valida y congela el resultado con `RoundingPolicy` (defaults
  `HALF_UP` + `per-line`). La secuencia A2/L24 es bruto → descuento de línea → neto → descuento
  global repartido con `Money.allocate` por neto de línea → impuestos; exclusivo
  `round(neto × tasa)`; inclusivo aditivo `round(incluido × tasa / (1 + Σ))` con
  `base = incluido − Σ impuestos`; `per-tax` suma bases por definición, multiplica una vez y reparte
  por base. Los totales cumplen `total = net + impuestos` y se rechaza overflow `BIGINT`/`Decimal`
  sin truncar.
- `TaxDefinition` es una versión inmutable por empresa y código con vigencia `[validFrom, validUntil)`
  y tratamiento de compra `credit`/`cost`; no se solapan vigencias del mismo código. Los snapshots
  del cálculo conservan definición, tasa, base, importe y tratamiento aunque la configuración cambie.
- `RoundingPolicySetting` fija `RoundingPolicy` por empresa y tipo de documento. Los puertos
  `TaxDefinitionStore` y `RoundingPolicyStore` se implementan en `BillingDb.taxDefinitions` y
  `BillingDb.roundingPolicies`.

## Integraciones verificadas solo por contrato

T5.14 cubre los flujos completos y la concurrencia contra PostgreSQL real, pero las integraciones
cuyos motores o adaptadores externos todavía no están disponibles se verifican **solo por contrato y
dobles funcionales** (fakes), no como integración real de extremo a extremo:

- **Inventory real**: `StockPort` se ejercita con el doble fiel de reservas/consumo/recepción/
  devolución; el adaptador real sobre las tablas de Inventory queda para su tarea de integración.
- **Contabilidad**: `PostingJob` y el despacho de posteo producen asientos balanceados y claves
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
  por el contrato de los stores; su servicio de proceso y el envío físico quedan en el host.

## Benchmarks

`engines/billing/bench` contiene el harness reproducible de T5.15 (core de cálculo/obligaciones y
adaptador PostgreSQL con series, consumo, outbox, consultas e idempotencia), parámetros, semilla fija
`20261220`, resultados reales en `bench/results/<fecha>-<commit>.md` y límites declarados. Se corre a
mano con `pnpm --filter @pazos-dev/billing-bench run bench` (requiere `pnpm build` previo); no forma
parte de `pnpm check`. No fija umbrales ni SLO. El perfil `stress` agrega la prueba de carga y
estrés `pg-stress-mixed` (rampa de workers 4/8/16/32 con carga mixta de pedidos venta→emisión,
consultas, outbox e idempotencia sobre PostgreSQL real) y su resultado real está en
[`bench/results/2026-12-23-86afbc1.md`](bench/results/2026-12-23-86afbc1.md). Ver
[`bench/README.md`](bench/README.md).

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

## Tests y gates

```bash
pnpm check          # build, typecheck y tests de todos los motores
pnpm lint           # oxlint
pnpm format:check   # prettier (no incluye Markdown)
```

Para correr solo Billing:

```bash
pnpm --filter @pazos-dev/billing-core run build
pnpm --filter @pazos-dev/billing-core run test
pnpm --filter @pazos-dev/billing-postgres run build
pnpm --filter @pazos-dev/billing-postgres run test
pnpm --filter @pazos-dev/billing-bench run bench
```

Los tests PostgreSQL usan `BILLING_TEST_DATABASE_URL` (base temporal sobre un servidor
administrativo) o levantan un clúster descartable con `initdb`/`pg_ctl`. La evidencia de la última
corrida está en [`docs/readiness.md`](docs/readiness.md).

## Plan y estándares

- Plan de la tarea: [`odd/tasks/billing.md`](odd/tasks/billing.md) (fase 3, specs S1, S5, S6, S8, S9,
  S10; decisiones DB11–DB28).
- Estándar de ingeniería: [`docs/engineering-standard.md`](../../docs/engineering-standard.md).
- Skill obligatoria del motor:
  [`.agents/skills/pragmatic-engineering/SKILL.md`](.agents/skills/pragmatic-engineering/SKILL.md).
- Contratos transversales: [`docs/multiempresa.md`](../../docs/multiempresa.md),
  [`docs/migraciones.md`](../../docs/migraciones.md),
  [`docs/idempotencia.md`](../../docs/idempotencia.md),
  [`docs/outbox-inbox.md`](../../docs/outbox-inbox.md).
