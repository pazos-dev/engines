# AGENTS.md

Motor de valoración y costos (`valuation`) del ERP modular: `packages/core` es el núcleo embebible
(dominio y aplicación CQRS, sin framework, I/O ni base de datos) y `packages/postgres` su adaptador
persistente. El plan de la tarea vive en `engines/valuation/odd/tasks/valuation.md` y es la fuente de
las cinco decisiones aprobadas (DV1–DV5). La skill obligatoria de ingeniería pragmática adaptada a
este motor vive en `.agents/skills/pragmatic-engineering/SKILL.md`: leé la referencia de la capa que
vas a tocar antes de cambiar código.

## Engineering standard

Aplica `docs/engineering-standard.md` de la raíz y la skill local. Donde el estándar y este archivo
difieran, manda el estándar de la raíz.

En resumen:

- Inspeccioná antes de escribir; reusá reglas, value objects y errores antes de inventar otros.
- La solución completa más chica. Sin capas ni patrones sin necesidad concreta.
- Antes de cambiar el contrato público, el schema persistido o el catálogo de errores, preguntá.
- Cada clase, archivo, interfaz o abstracción justifica una responsabilidad distinta.

## Decisiones y alcance (DV1–DV5)

- **DV1**: método inicial y alcance; promedio ponderado por defecto, configuración por empresa con
  override opcional por depósito (`weighted-average` | `fifo`) y capas/estado por
  empresa/depósito/artículo.
- **DV2**: stock negativo y fechas retroactivas se rechazan con error nombrado; una salida sin costo
  o capa suficiente y un movimiento anterior al último del artículo/depósito fallan sin recálculo
  histórico.
- **DV3**: moneda funcional por empresa; un costo en otra moneda se convierte al registrarse con
  `ExchangeRate` del kernel y la cotización queda congelada en el evento.
- **DV4**: ajustes de costo append-only con motivo y fecha; período cerrado opcional configurado por
  empresa: un ajuste que toca un período cerrado se rechaza.
- **DV5**: el costo de ventas se expone por consulta (período/empresa) y por outbox versionado al
  host en la misma UoW del hecho.

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Un motor no importa el paquete de otro motor; sólo ids opacos y snapshots que entrega el host.
  Valuation no maneja cantidades físicas ni movimientos (Inventory), precios de venta, compras o
  facturación (Billing), asientos contables (Contabilidad) ni márgenes e informes (host/Reporting);
  expone el costo de ventas como dato para que el host pida el asiento.
- Los importes y totales usan `Money`; los costos unitarios y cantidades exactas usan `Decimal` de
  `@pazos-dev/money`; nunca `number` flotante para magnitudes exactas.
- Multiempresa: el ámbito de empresa y el actor salen del host (`CompanyScope`); no viaja
  `companyId` en DTO de negocio. En Postgres se fija por transacción con `app.company_id` y RLS
  forzada (`docs/multiempresa.md`).
- El alcance de cada task sale del plan: dominio, puertos, errores, migraciones, SQL y stores se
  agregan con pruebas primero y no se adelantan entre tasks.

## Idioma

- Identificadores, API pública y mensajes de commit: inglés.
- Comentarios de código: español sin acentos (como el resto del repo).
- README y docs: español con acentos.
- Nombres de test: inglés, consistentes con `tests/public-api.test.mjs`.

## Tests y gates

Los tests son `packages/*/tests/**/*.test.mjs` con `node:test`, leyendo `dist/`; sin mocks, fakes
funcionales de los puertos y PostgreSQL real para persistencia. Sin verificación observada no se
marca `hecho` en `odd/tasks/estado.md`.

`pnpm check`, `pnpm lint` y `pnpm format:check` desde la raíz.
