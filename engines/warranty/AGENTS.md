# AGENTS.md

Motor de garantías (`warranty`) del ERP modular: `packages/core` es el núcleo embebible (dominio y
aplicación CQRS, sin framework, I/O ni base de datos) y `packages/postgres` su adaptador persistente.
El plan de la tarea vive en `engines/warranty/odd/tasks/warranty.md` y es la fuente de las doce
decisiones aprobadas (DW1–DW12). La skill obligatoria de ingeniería pragmática adaptada a este motor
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

## Decisiones y alcance (DW1–DW12)

- **DW1–DW2**: sujeto cantidad o unidad física, con identificadores físicos genéricos opcionales;
  garantías `issued` y `received` independientes sobre la misma unidad, sin inferir equivalencia de
  cobertura ni efecto cruzado.
- **DW3**: disparadores invoice, delivery, activation o manual; inicio diferido, vigencia derivada
  `[startsAt, endsAt)` y fechas desconocidas pendientes con motivo, nunca reemplazadas por `now()`.
- **DW4**: políticas versionadas reutilizables, asignaciones independientes por sellable y tercero,
  snapshots congelados que no se recalculan al desactivar una política.
- **DW5**: continuidad `remaining` / `restart` / `manual`, reemplazos parciales y cadena de sucesores;
  saldo por grant exacto y no negativo.
- **DW6**: siete estados de reclamo con transiciones explícitas, historial append-only y
  concurrencia por versión.
- **DW7**: resoluciones tipadas con líneas, revisiones inmutables y ejecuciones parciales
  idempotentes por hecho.
- **DW8**: orígenes `billing` / `manual` / `replacement` / `import` inmutables, evidencia externa y
  auditoría sin binarios ni OCR.
- **DW9**: core independiente, CQRS, PostgreSQL modular con schema `warranty`, RLS y UoW.
- **DW10**: integración con hosts y otros motores por hechos públicos versionados, outbox/inbox y
  contratos opacos; nunca invocar ni importar otro motor.
- **DW11**: fachada modular única, comandos y consultas explícitas, DTO planos y errores tipados.
- **DW12**: TDD incremental, skill obligatoria, gates, benchmarks y verificación observada.

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Un motor no importa el paquete de otro motor; sólo ids opacos y snapshots que entrega el host.
  Warranty no ejecuta reparaciones, movimientos de stock, dinero, impuestos, facturas ni reembolsos.
- Cantidades, términos y saldos exactos usan `Decimal` de `@pazos-dev/money`; nunca `number`
  flotante para cantidades exactas.
- Multiempresa (DW9): el ámbito de empresa y el actor salen del host (`CompanyScope`); no viaja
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
