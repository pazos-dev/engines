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

T5.1 deja el scaffold publicable del motor: los dos paquetes compilan y exponen su superficie vacía,
con la skill `pragmatic-engineering` adaptada a Billing. Dominio, casos de uso, persistencia y
migraciones llegan en T5.2 en adelante; no hay comportamiento de negocio implementado todavía.

## Paquetes

| Paquete | Ruta | Rol |
| --- | --- | --- |
| `@pazos-dev/billing-core` | `packages/core` | Dominio puro y aplicación CQRS, independiente de persistencia y frameworks |
| `@pazos-dev/billing-postgres` | `packages/postgres` | Schema `billing`, migraciones versionadas, RLS, repositorios y Unit of Work |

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

`@pazos-dev/billing-core` y `@pazos-dev/billing-postgres` exportan desde su raíz. En T5.1 la
superficie pública está vacía a propósito; cada task agrega los símbolos mínimos necesarios y los
fija en `tests/public-api.test.mjs`.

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
