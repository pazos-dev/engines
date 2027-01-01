# AGENTS.md

Motor de órdenes de trabajo (`workorder`) del ERP modular: `packages/core` es el núcleo embebible
(dominio y aplicación CQRS, sin framework, I/O ni base de datos) y `packages/postgres` su adaptador
persistente. El plan de la tarea vive en `engines/workorder/odd/tasks/workorder.md`: mandan sus
`## Specs` (S17–S33) y el diseño acordado (R1–R8) las completa. La skill obligatoria de ingeniería
pragmática adaptada a este motor vive en `.agents/skills/pragmatic-engineering/SKILL.md`: leé la
referencia de la capa que vas a tocar antes de cambiar código.

## Engineering standard

Aplica `docs/engineering-standard.md` de la raíz y la skill local. Donde el estándar y este archivo
difieran, manda el estándar de la raíz.

En resumen:

- Inspeccioná antes de escribir; reusá reglas, value objects y errores antes de inventar otros.
- La solución completa más chica. Sin capas ni patrones sin necesidad concreta.
- Antes de cambiar el contrato público, el schema persistido o el catálogo de errores, preguntá.
- Cada clase, archivo, interfaz o abstracción justifica una responsabilidad distinta.

## Reglas del motor

- Una orden tiene 0..n entradas y 0..n salidas, y es de cliente o interna; el tipo no cambia.
- El estado técnico se deriva de las líneas y no se guarda; cierre, entrega y reapertura son hechos
  aparte (R1).
- La autorización apunta a pares (línea, revisión) y no lleva importes (S22, R2).
- Historial solo de agregado; corregir crea una versión nueva y nada se borra (S23).
- Ejecuciones y hechos de material son inmutables; una corrección es un hecho compensatorio (R4, R5).
- Toda mutación de una orden exige `expectedRevision`; el número es correlativo por empresa desde
  1000 (S29, R6).
- La clave del equipo se guarda cifrada por puerto del host y nunca aparece en claro, en historial,
  eventos, errores ni respuestas idempotentes (S32, R7).

## No negociables

- Exportaciones con nombre; un `index.ts` de barril por carpeta. Nada de `export default`.
- ESM `NodeNext`: imports relativos con `.js`; los tipos van con `import type`.
- Entidades inmutables: campos `readonly`, validación al construir y `Object.freeze(this)`.
- Errores: una clase por concepto con constructores nombrados, extendiendo `DomainError` o
  `ApplicationError`.
- El dominio no conoce I/O, reloj, frameworks ni base de datos. Los puertos viven en `application`.
- Un motor no importa el paquete de otro motor; sólo ids opacos y snapshots que entrega el host.
  WorkOrder no maneja precios ni cobros (Billing, Treasury), stock (Inventory), garantías (Warranty)
  ni usuarios y permisos (Identity).
- Las cantidades usan `Decimal` de `@pazos-dev/money`; nunca `number` flotante para magnitudes
  exactas. El motor no guarda dinero.
- Multiempresa: el ámbito de empresa y el actor salen del host (`CompanyScope`); no viaja
  `companyId` en DTO de negocio. En Postgres se fija por transacción con `app.company_id` y RLS
  forzada (`docs/multiempresa.md`).
- El alcance de cada task sale del plan: dominio, puertos, errores, migraciones, SQL y stores se
  agregan con pruebas primero y no se adelantan entre tasks.

## Idioma

- Identificadores, API pública y mensajes de commit: inglés.
- Comentarios de código: español sin acentos (como el resto del repo).
