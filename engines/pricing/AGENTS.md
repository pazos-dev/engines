# AGENTS.md

Motor de precios (`pricing`) del ERP modular: `packages/core` es el núcleo embebible (dominio,
comandos, consultas y adaptador en memoria) y `packages/postgres` su adaptador persistente. El
plan de la tarea vive en `engines/pricing/odd/tasks/pricing.md`.

## Engineering standard

Aplica `docs/engineering-standard.md` de la raíz y la skill de ingeniería pragmática del motor
(`.agents/skills/pragmatic-engineering/SKILL.md`). Donde el estándar y este archivo difieran, manda
el estándar de la raíz.

En resumen:

- Inspeccioná antes de escribir; reusá reglas y value objects antes de inventar otros.
- La solución completa más chica. Sin capas ni patrones sin necesidad concreta.
- Antes de cambiar el contrato público, el schema persistido o el catálogo de errores, preguntá.

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Multiempresa (D2): el ámbito de empresa sale del host (`CompanyScope`); en Postgres se fija por
  transacción con `app.company_id` y RLS forzada (`docs/multiempresa.md`).
- Tests: `packages/*/tests/**/*.test.mjs` con `node:test`, leyendo `dist/`; sin mocks, fakes
  funcionales de los puertos. Nombres de test en inglés.
- Un motor no importa el paquete de otro motor; sólo ids opacos (`sellableId`) y snapshots que
  entrega el host. Todo importe y factor usa `@pazos-dev/money`.

## Idioma

- Identificadores, API pública y mensajes de commit: inglés.
- Comentarios de código: español sin acentos (como el resto del repo).
- README y docs: español con acentos.

## Gates

`pnpm check`, `pnpm lint` y `pnpm format:check` desde la raíz. Sin verificación observada no se marca
`hecho` en `odd/tasks/estado.md`.
