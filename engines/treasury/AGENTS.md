# AGENTS.md

Motor de tesorería (`treasury`) del ERP modular: `packages/core` es el núcleo embebible (dominio y
aplicación CQRS, sin framework, I/O ni base de datos) y `packages/postgres` su adaptador persistente.
El plan de la tarea vive en `engines/treasury/odd/tasks/treasury.md` y es la fuente de las seis
decisiones aprobadas (DT1–DT6). La skill obligatoria de ingeniería pragmática adaptada a este motor
vive en `.agents/skills/pragmatic-engineering/SKILL.md`: leé la referencia de la capa que vas a tocar
antes de cambiar código.

## Engineering standard

Aplica `docs/engineering-standard.md` de la raíz y la skill local. Donde el estándar y este archivo
difieran, manda el estándar de la raíz.

En resumen:

- Inspeccioná antes de escribir; reusá reglas, value objects y errores antes de inventar otros.
- La solución completa más chica. Sin capas ni patrones sin necesidad concreta.
- Antes de cambiar el contrato público, el schema persistido o el catálogo de errores, preguntá.
- Cada clase, archivo, interfaz o abstracción justifica una responsabilidad distinta.

## Decisiones y alcance (DT1–DT6)

- **DT1**: un único agregado `Account` con tipo (`cash` | `bank`), moneda, estado y referencia
  contable opaca opcional; `PaymentMethod` como catálogo cerrado (`cash`, `transfer`, `card`,
  `check`, `other`).
- **DT2**: conciliación bancaria manual por movimiento: se marcan movimientos conciliados con
  referencia de extracto opcional; sin importación de archivos ni cruce automático.
- **DT3**: un pago sin imputación es anticipo; su disponible (monto − imputaciones) se aplica a
  obligaciones futuras de la misma contraparte y moneda; la anulación devuelve disponible.
- **DT4**: un pago en moneda distinta de la obligación se convierte al imputar con `ExchangeRate`
  del kernel y la cotización queda congelada en el evento.
- **DT5**: el saldo derivado se expone con la misma regla en la consulta del core y en una vista SQL
  del schema `treasury`, sin tabla de saldo como verdad duplicada.
- **DT6**: Treasury emite eventos outbox versionados (movimiento, anulación, imputación) en la misma
  UoW; el host coordina el asiento contable contra Contabilidad.

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Un motor no importa el paquete de otro motor; sólo ids opacos y snapshots que entrega el host.
  Treasury no maneja obligaciones (Billing), asientos contables (Contabilidad) ni stock (Inventory);
  expone los movimientos y la vista de saldo derivada como datos para que el host coordine asientos
  y reporting.
- Los importes y totales usan `Money`; los tipos de cambio usan `ExchangeRate` y `Decimal` de
  `@pazos-dev/money`; nunca `number` flotante para magnitudes exactas.
- Multiempresa: el ámbito de empresa y el actor salen del host (`CompanyScope`); no viaja
  `companyId` en DTO de negocio. En Postgres se fija por transacción con `app.company_id` y RLS
  forzada (`docs/multiempresa.md`).
- El alcance de cada task sale del plan: dominio, puertos, errores, migraciones, SQL y stores se
  agregan con pruebas primero y no se adelantan entre tasks.

## Idioma

- Identificadores, API pública y mensajes de commit: inglés.
- Comentarios de código: español sin acentos (como el resto del repo).
