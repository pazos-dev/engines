# Warranty — motor de garantías

Documento de sesión de la tarea T10 del plan maestro `odd/tasks/erp-modular.md`: motor de garantías en
`engines/warranty` con `@pazos-dev/warranty-core` y `@pazos-dev/warranty-postgres`. Estado: plan
escrito; el detalle fino se cierra antes de T10.1 (ver `## Abiertos`).

## Cómo retomar

- Tarea **T10** · Spec **S8** · Fase 3 (políticas y garantías otorgadas) y fase 5 (reclamos y
  resoluciones) · depende de T2 (convenciones), T3 (Party opaco), T5 (origen de la garantía); T9 para
  resoluciones en fase 5.
- Superficie de edición: `engines/warranty/**`.
- Leer este documento completo hasta `## Log`. Ningún motor importa el paquete de otro; cliente,
  documento/línea de venta y orden de trabajo se referencian por ids opacos (D1).
- Tablero: al arrancar y al cerrar cada task, marcá su estado en `odd/tasks/estado.md` (regla y leyenda en el tablero).
- Gates: `pnpm check`, `pnpm lint`, `pnpm format:check`.

## Specs

- **S8** — Garantías otorgadas distintas de las políticas:
  > "Debe distinguir las políticas de las garantías efectivamente otorgadas."
  > "implementaría desde el principio las garantías otorgadas, porque no todas las garantías
  > comienzan necesariamente en la fecha de facturación."

Del relevamiento del dueño (L3), los conceptos separados:

| Concepto | Ejemplo |
| --- | --- |
| `WarrantyPolicy` | Las pantallas tienen 90 días de garantía. |
| `Warranty` | Esta pantalla concreta vendida tiene garantía hasta determinada fecha. |
| `WarrantyClaim` | El cliente reclama por una pantalla defectuosa. |
| `WarrantyResolution` | Se sustituye, repara o rechaza la reclamación. |

## Decisiones heredadas del plan maestro

- **D1** — Monolito modular; ids opacos y snapshots, sin imports entre motores.
- **D2** — Multiempresa por ámbito de adaptador con RLS forzado; `companyId` nunca en DTOs de negocio;
  `actorId` opaco para auditoría.
- **D12** — Warranty tiene `WarrantyPolicy` (término, cobertura, disparador de inicio:
  `invoice | delivery | activation`), `WarrantyGrant` (garantía otorgada con snapshot de política,
  `partyId` y documento/línea de origen opacos, `startsAt`/`endsAt`, override con razón),
  `WarrantyClaim` y `WarrantyResolution` (con `WorkOrder` opaco). La venta congela el snapshot de
  política y encola la garantía otorgada por outbox; `startsAt` no es necesariamente la fecha de
  factura.
- **D16** — Superficie exclusiva `engines/warranty/**`.
- **D17** — Migraciones versionadas y tests de idempotencia/concurrencia.

## Modelo y contrato

### Fase 3 — políticas y garantías otorgadas

- **`WarrantyPolicy`** — `{ id, scope: sellableId opaco, term: duración, coverage: condiciones,
  startsOn: "invoice" | "delivery" | "activation", active }`; el alcance puede ser artículo,
  variante o servicio (todo opaco vía `sellableId`). El motor no consulta Catalog.
- **`WarrantyGrant`** (garantía otorgada) — nace por outbox de una venta emitida (Billing) o por alta
  manual autorizada (definir): `{ id, policyId, policySnapshot, partyId opaco, sourceDocumentId,
  sourceLineId, sellableId, serial?... (ver Abiertos), startsAt, endsAt, status }`. `startsAt` se
  calcula según el disparador de la política (fecha de factura, entrega o activación) y admite
  override con razón registrada; `endsAt` según término. Estados: `active`, `expired`, `void`.
  Una garantía otorgada no se edita: se anula o vence.
- **Comandos/consultas** — alta/edición/baja lógica de políticas; consulta de políticas por
  `sellableId` y vigencia; creación idempotente de `WarrantyGrant` desde mensaje de outbox con
  `messageId`/documento como clave; consultas de garantías por serie, cliente, documento o rango de
  fechas; vencimiento por fecha de consulta (el core no lee reloj: recibe el instante).
- **Outbox** — consume el evento de garantía otorgada que produce Billing; la deduplicación es por
  inbox (D4/D12).

### Fase 5 — reclamos y resoluciones

- **`WarrantyClaim`** — `{ id, warrantyId, partyId opaco, description, evidenceRefs: ids opacos de
  Documents, status, openedAt, closedAt? }`; solo se reclama una garantía vigente.
- **`WarrantyResolution`** — `{ id, claimId, kind: "replacement" | "repair" | "reject" | otro,
  workOrderId? opaco, notes, resolvedAt }`; una resolución por reclamo; la reparación referencia una
  orden de trabajo (WorkOrder) sin que Warranty la ejecute; el reemplazo puede generar documento en
  Billing/Host (no desde Warranty).
- **Transiciones** — `claim: open → inReview → resolved | rejected` (definir); resolución inmutable;
  anulación por evento nuevo si aplica.

## Invariantes

- Política y garantía otorgada separadas: cambios en una política no reescriben garantías ya
  otorgadas (snapshot congelado).
- `startsAt` no depende necesariamente de la factura; override requiere razón registrada.
- Reclamar solo garantías vigentes al instante recibido; una resolución por reclamo.
- Alta de garantía desde outbox idempotente por mensaje/documento: reintento no duplica.
- Multiempresa con RLS; `actorId` opaco para auditoría de overrides/resoluciones.
- Sin dinero ni stock en el motor.

## Fuera de alcance

Políticas en Catálogo (viven en Warranty); ejecución técnica (WorkOrder); archivos y PDFs
(Documents); facturación/notas por reemplazo (Billing); contabilidad; notificaciones (host); planes
SaaS.

## Adaptador Postgres

- Schema `warranty`, migraciones `up`/`down`, tablas de políticas, garantías otorgadas, reclamos y
  resoluciones con `company_id` y RLS `ENABLE` + `FORCE` + `USING`/`WITH CHECK` (D2).
- Índices para búsqueda por `sellableId`/vigencia, serie/cliente/documento; unique de resolución por
  reclamo e idempotencia de outbox.
- Adaptador en memoria con paridad; tests de vencimiento, reclamo no vigente rechazado, resolución
  única, idempotencia y aislamiento.

## Tasks

- **T10.1** · S8 · worker · `feat(warranty): scaffold warranty engine packages` — `AGENTS.md`,
  `README.md`, `packages/core` y `packages/postgres`, tsconfigs, barriles y test de API pública.
- **T10.2** · S8 · worker · `feat(warranty): add warranty policy and granted warranty domain` —
  `WarrantyPolicy`, `WarrantyGrant`, snapshot de política, `startsOn`, `startsAt`/`endsAt`, override
  con razón, estados y errores; tests.
- **T10.3** · S8 · worker · `feat(warranty): add policy and grant commands, queries and memory adapter`
  — alta de políticas, consulta por `sellableId`/vigencia, creación idempotente de garantía desde
  outbox, consultas por serie/cliente/documento; tests de contrato.
- **T10.4** · S8 · worker · `feat(warranty): persist warranties in postgres with rls` — schema,
  migraciones, RLS, índices, unique de dedupe de outbox; tests de integración, paridad y aislamiento.
- **T10.5** · S8 · worker · `feat(warranty): add claims and resolutions` — `WarrantyClaim`,
  `WarrantyResolution`, estado/tramitación, vínculo opaco con WorkOrder y evidencia opaca de
  Documents; tests de vigencia y resolución única.
- **T10.6** · S8 · worker · `docs(warranty): document policies, granted warranties and claims` —
  README con modelo, puertos, errores, esquema y contrato con Billing/WorkOrder/host; verificación
  final de gates.

## Abiertos (cerrar antes de T10.1)

- Captura del número de serie/IMEI en la línea de venta: campo del snapshot de línea de Billing y/o
  de `WarrantyGrant`.
- Disparadores de inicio permitidos y cómo se registra la fecha de entrega/activación cuando no
  coincide con la factura.
- Alcance exacto de la política (por `sellableId`: artículo, variante, servicio/variante de
  servicio) y condiciones de cobertura.
- Qué cubre una resolución de reemplazo: si genera nota/venta en Billing (lo coordina el host) y si
  cancela o crea nueva garantía.
- Si existe alta manual de garantía y quién la autoriza; requisitos de evidencia del reclamo.
- Estados exactos de claim/resolution.

## Log

- **L1** — Sesión habilitada por el dueño: crear la carpeta de cada motor con los `.md` de cada plan
  por separado para abrir sesiones en cada uno. Pedido original, revisión y decisiones de
  arquitectura en `odd/tasks/erp-modular.md` (`## Log`, L1–L5). Esta sesión retoma T10.
