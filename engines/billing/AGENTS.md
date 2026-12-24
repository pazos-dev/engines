# AGENTS.md

Motor comercial (`billing`) del ERP modular: `packages/core` es el núcleo embebible (dominio y
aplicación CQRS, sin framework, I/O ni base de datos) y `packages/postgres` su adaptador persistente.
El plan de la tarea vive en `engines/billing/odd/tasks/billing.md` y es la fuente de las decisiones
aprobadas DB11–DB28. La skill obligatoria de ingeniería pragmática adaptada a este motor vive en
`.agents/skills/pragmatic-engineering/SKILL.md`: leé la referencia de la capa que vas a tocar antes de
cambiar código.

## Engineering standard

Aplica `docs/engineering-standard.md` de la raíz. Donde el estándar y este archivo difieran, manda
el estándar de la raíz.

En resumen:

- Inspeccioná antes de escribir; reusá reglas, value objects y errores antes de inventar otros.
- La solución completa más chica. Sin capas ni patrones sin necesidad concreta.
- Antes de cambiar el contrato público, el schema persistido o el catálogo de errores, preguntá.
- Cada clase, archivo, interfaz o abstracción justifica una responsabilidad distinta.

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Un motor no importa el paquete de otro motor; sólo ids opacos y snapshots que entrega el host. Todo
  importe, tasa y reparto usa `@pazos-dev/money` (`Money`, `Decimal`, `Currency`, `ExchangeRate`,
  `RoundingMode`); nunca `number` para dinero.
- Multiempresa (DB26): el ámbito de empresa y el actor salen del host (`CompanyScope`); en Postgres
  se fija por transacción con `app.company_id` y RLS forzada (`docs/multiempresa.md`).
- Ventas y compras comparten motor pero conservan entidades y reglas diferenciadas (`Sale` y
  `Purchase`, no una operación genérica). Facturación, cumplimiento físico, obligaciones y
  liquidación son hechos distintos.
- SQL/migraciones y comportamiento de dominio se implementan en las tasks T5.2+ del plan; no se
  adelantan en el scaffold.
- Tests: `packages/*/tests/**/*.test.mjs` con `node:test`, leyendo `dist/`; sin mocks, fakes
  funcionales de los puertos y PostgreSQL real para persistencia. Nombres de test en inglés.

## Idioma

- Identificadores, API pública y mensajes de commit: inglés.
- Comentarios de código: español sin acentos (como el resto del repo).
- README y docs: español con acentos.

## Gates

`pnpm check`, `pnpm lint` y `pnpm format:check` desde la raíz. Sin verificación observada no se marca
`hecho` en `odd/tasks/estado.md`.
